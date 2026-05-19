import { createHash, randomUUID } from "node:crypto";
import type {
  CalendarAttendeeContract,
  CalendarEventCreateExecuteResponse,
  CalendarEventCreatePrepareResponse,
  CalendarEventCreateRequest,
  CalendarEventDeleteExecuteResponse,
  CalendarEventDeletePrepareResponse,
  CalendarEventDeleteRequest,
  CalendarEventModifyExecuteResponse,
  CalendarEventModifyPrepareResponse,
  CalendarEventModifyRequest,
  CalendarEventPreparePayload,
  CalendarEventTimeInput,
  CalendarEventView,
  ContactCreateExecuteResponse,
  ContactCreatePrepareResponse,
  ContactCreateRequest,
  ContactDeleteExecuteResponse,
  ContactDeletePrepareResponse,
  ContactDeleteRequest,
  ContactModifyExecuteResponse,
  ContactModifyPrepareResponse,
  ContactModifyRequest,
  ContactView,
  DocsDocumentModifyExecuteResponse,
  DocsDocumentModifyPrepareResponse,
  DocsDocumentModifyRequest,
  DriveFileCreateExecuteResponse,
  DriveFileCreatePrepareResponse,
  DriveFileCreateRequest,
  DriveFileDeleteExecuteResponse,
  DriveFileDeletePrepareResponse,
  DriveFileDeleteRequest,
  DriveFileMoveExecuteResponse,
  DriveFileMovePrepareResponse,
  DriveFileMoveRequest,
  DriveFileRenameExecuteResponse,
  DriveFileRenamePrepareResponse,
  DriveFileRenameRequest,
  DriveFileUpdateContentExecuteResponse,
  DriveFileUpdateContentPrepareResponse,
  DriveFileUpdateContentRequest,
  DrivePermissionDiff,
  DrivePermissionModifyExecuteResponse,
  DrivePermissionModifyPrepareResponse,
  DrivePermissionModifyRequest,
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
  GmailLabelModifyExecuteResponse,
  GmailLabelModifyPrepareResponse,
  GmailLabelModifyRequest,
  GmailMessageDeleteExecuteResponse,
  GmailMessageDeletePrepareResponse,
  GmailMessageDeleteRequest,
  GmailMessageTrashExecuteResponse,
  GmailMessageTrashPrepareResponse,
  GmailMessageTrashRequest,
  GoogleMutationExecuteEnvelope,
  GoogleMutationPrepareEnvelope,
  Reversibility,
  RiskClass,
} from "@labz/contracts";

import {
  ApprovalRequiredError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UpstreamError,
  ValidationError,
} from "../../errors.js";
import {
  CalendarClient,
  ContactsClient,
  DocsClient,
  DriveClient,
  GmailClient,
  GoogleOAuthClient,
  OAuthUpstreamError,
  hasCalendarWriteAccess,
  hasContactsWriteAccess,
  hasDocsWriteAccess,
  hasDriveWriteAccess,
  hasGmailWriteAccess,
  type CalendarAttendeeInput,
  type CalendarEventInput,
  type CalendarEventModification,
  type CalendarEventResource,
  type ContactInput,
  type ContactResource,
  type DriveFileResource,
  type DrivePermissionInput,
  type DrivePermissionRecord,
  type StoredTokens,
  type TokenStore,
} from "../../providers/google/index.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import { authorize, describeAction } from "../permissions.js";

/**
 * Google mutation service — ADR-0009 §2.
 *
 * Every public method follows the same shape (mirrors gmail-send.ts):
 *
 *   1. `allow(actionClass)` — risk-classify per services/permissions.
 *   2. Load tokens, check the appropriate write scope.
 *   3. Read the current upstream resource when the approval card
 *      needs a before/after diff.
 *   4. Compute structural change summary + content hashes (never
 *      raw diff text in the audit log — ADR-0009 §5).
 *   5. `approvals.create(...)` with a content-rich payload preview;
 *      the operator sees the real mutation in the approval card.
 *   6. Append `<action>.prepare` audit entry; return a prepared
 *      envelope carrying `prepareId` + `approvalId`.
 *
 * On execute:
 *
 *   1. Look up the prepared envelope by id (in-memory map).
 *   2. Refuse if the approval id doesn't match or is non-grant.
 *   3. Mark the prepared envelope consumed BEFORE the upstream
 *      call so a failure cannot be retried against the same
 *      approval (high-risk: one approval, one attempt).
 *   4. Call the surface client; emit `<action>.execute` audit entry
 *      with the redacted detail set documented in ADR-0009 §5.
 *
 * Hard rules (ADR-0009 §6 / docs/security/audit-logging.md):
 *   - Bodies, attendee emails, file content bytes, contact PII, and
 *     full diff text are NEVER persisted to the audit log.
 *   - Persisted: SHA-256 hashes of canonicalized before/after
 *     payloads, structural change summaries, action class, target,
 *     outcome, provider ids.
 *   - Drive permission-modify is the exception in §5: principal
 *     email addresses for ACL grants are recorded (because the ACL
 *     records them anyway). Principals removed are recorded by their
 *     permission id or hash, not their email.
 */

const PREPARE_TTL_MS = 30 * 60_000; // 30 minutes

interface InternalPrepare<TPayload> {
  prepareId: string;
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  approvalId: string;
  preparedAt: number;
  preparedAtIso: string;
  preparedAuditId: string;
  lastTransitionAuditId: string;
  /** Surface-specific snapshot used by execute to do the actual write. */
  inflight: TPayload;
  /** Public-facing payload returned in prepare response. */
  publicPayload: unknown;
  state: "prepared" | "approval-denied" | "executed" | "failed";
  providerResourceId: string | null;
  failureReason: string | null;
  consumedAt: string | null;
  /** Action-target string used for audit entries. */
  target: string;
  /** Optional pre-computed hashes for audit detail. */
  beforeHash?: string;
  afterHash?: string;
  /** Optional structural summary persisted to audit on execute. */
  structuralSummary?: string;
}

export interface GoogleMutationsDependencies {
  oauth: GoogleOAuthClient | null;
  tokenStore: TokenStore;
  gmail: GmailClient;
  calendar: CalendarClient;
  drive: DriveClient;
  docs: DocsClient;
  contacts: ContactsClient;
  approvals: ApprovalsService;
  audit: AuditLog;
  /** Resolves the connected account's primary email (Labeeb identity pin). */
  resolveSenderEmail: () => Promise<string | null>;
}

import { GoogleDocsEditsMutationService } from "./docs-edits.js";
import { GoogleMutationsBase } from "./helpers.js";
import { calendarToView, canonicalize, classifyCalendarModifyAction, computeLinkShareTransition, contactToView, decodeBody, diffContactFields, isLikelyEmail, normalizeAttendee, renderCalendarPreview, renderContactPreview, renderEmailPreview, renderPermissionPreview, sanitizeContactEmails, sanitizeContactOrgs, sanitizeContactPhones, sanitizePermission, sanitizeStringArray, sha256Hex, sha256HexBytes, stringOr, summarizeCalendarChange, summarizeDocsRequests } from "./helpers.js";

export class GoogleContactsMutationsService extends GoogleDocsEditsMutationService {
  async prepareContactCreate(
    input: ContactCreateRequest,
  ): Promise<ContactCreatePrepareResponse> {
    this.allow("google.contacts.contact.create");
    await this.ensureWriteToken("google.contacts.contact.create", hasContactsWriteAccess);
    const givenName = stringOr(input.givenName).trim();
    const familyName = stringOr(input.familyName).trim();
    const emails = sanitizeContactEmails(input.emails);
    if (!givenName && !familyName && emails.length === 0) {
      throw new ValidationError("contact must have at least a name or one email");
    }
    const after: ContactView = {
      resourceName: null,
      givenName,
      familyName,
      emails,
      phoneNumbers: sanitizeContactPhones(input.phoneNumbers),
      organizations: sanitizeContactOrgs(input.organizations),
      notes: input.notes?.trim() || null,
    };
    const payload = { after };
    const target = `google:contacts:new`;
    const approval = this.deps.approvals.create({
      actionClass: "google.contacts.contact.create",
      riskClass: "low",
      reversibility: "reversible",
      // ADR-0009 §5 + docs/security/audit-logging.md §8.1: a contact's
      // email is the contact's identity, not a routing destination, and
      // must NOT land in audit-log intent. The approval card sees the
      // full preview via the typed payload — that is the operator's
      // review surface. Audit gets structural counts only.
      intent: `Create contact ${[givenName, familyName].filter(Boolean).join(" ") || "(unnamed)"} (${emails.length} email(s), ${after.phoneNumbers.length} phone(s)).`,
      target,
      payloadPreview: renderContactPreview(null, after),
    });
    const inflight = {
      input: {
        givenName: givenName || undefined,
        familyName: familyName || undefined,
        emails: emails.length > 0 ? emails : undefined,
        phoneNumbers: after.phoneNumbers.length > 0 ? after.phoneNumbers : undefined,
        organizations: after.organizations.length > 0 ? after.organizations : undefined,
        notes: after.notes ?? undefined,
      } satisfies ContactInput,
    };
    return this.recordPrepare<ContactCreatePrepareResponse, typeof inflight>({
      actionClass: "google.contacts.contact.create",
      riskClass: "low",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        emailCount: emails.length,
        phoneCount: after.phoneNumbers.length,
        organizationCount: after.organizations.length,
        hasNotes: Boolean(after.notes),
      },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeContactCreate(
    prepareId: string,
    approvalId: string,
  ): Promise<ContactCreateExecuteResponse> {
    this.allow("google.contacts.contact.create");
    return this.executeMedHighAction<
      { input: ContactInput },
      { resourceName: string; displayName: string }
    >({
      prepareId,
      approvalId,
      actionClass: "google.contacts.contact.create",
      riskClass: "low",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const created = await this.deps.contacts.createContact(accessToken, inflight.input);
        return {
          providerResourceId: created.resourceName,
          auditDetail: {
            resourceName: created.resourceName,
            emailCount: created.emails.length,
            phoneCount: created.phoneNumbers.length,
            organizationCount: created.organizations.length,
          },
          result: { resourceName: created.resourceName, displayName: created.displayName },
        };
      },
    });
  }

  async prepareContactModify(
    input: ContactModifyRequest,
  ): Promise<ContactModifyPrepareResponse> {
    this.allow("google.contacts.contact.modify");
    const tokens = await this.ensureWriteToken(
      "google.contacts.contact.modify",
      hasContactsWriteAccess,
    );
    const resourceName = stringOr(input.resourceName).trim();
    if (!resourceName) throw new ValidationError("resourceName is required");
    const existing = await this.deps.contacts.getContact(tokens.accessToken, resourceName);
    if (!existing) throw new NotFoundError(`Contact "${resourceName}" not found.`);
    const before = contactToView(existing);
    const after: ContactView = {
      resourceName,
      givenName: input.givenName?.trim() ?? before.givenName,
      familyName: input.familyName?.trim() ?? before.familyName,
      emails: input.emails !== undefined ? sanitizeContactEmails(input.emails) : before.emails,
      phoneNumbers:
        input.phoneNumbers !== undefined ? sanitizeContactPhones(input.phoneNumbers) : before.phoneNumbers,
      organizations:
        input.organizations !== undefined ? sanitizeContactOrgs(input.organizations) : before.organizations,
      notes:
        input.notes !== undefined ? input.notes?.trim() || null : before.notes,
    };
    const payload = { resourceName, before, after };
    const target = `google:contacts:${resourceName}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.contacts.contact.modify",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Modify contact ${before.givenName} ${before.familyName}.`,
      target,
      payloadPreview: renderContactPreview(before, after),
    });
    const contactInput: ContactInput = {
      givenName: input.givenName,
      familyName: input.familyName,
      emails: input.emails,
      phoneNumbers: input.phoneNumbers,
      organizations: input.organizations,
      notes: input.notes,
    };
    const inflight = { resourceName, etag: existing.etag ?? "", input: contactInput };
    return this.recordPrepare<ContactModifyPrepareResponse, typeof inflight>({
      actionClass: "google.contacts.contact.modify",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        resourceName,
        fieldsChanged: diffContactFields(before, after),
      },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeContactModify(
    prepareId: string,
    approvalId: string,
  ): Promise<ContactModifyExecuteResponse> {
    this.allow("google.contacts.contact.modify");
    return this.executeMedHighAction<
      { resourceName: string; etag: string; input: ContactInput },
      { resourceName: string; displayName: string }
    >({
      prepareId,
      approvalId,
      actionClass: "google.contacts.contact.modify",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.contacts.modifyContact(
          accessToken,
          inflight.resourceName,
          inflight.etag,
          inflight.input,
        );
        return {
          providerResourceId: updated.resourceName,
          auditDetail: {
            resourceName: updated.resourceName,
            emailCount: updated.emails.length,
            phoneCount: updated.phoneNumbers.length,
          },
          result: { resourceName: updated.resourceName, displayName: updated.displayName },
        };
      },
    });
  }

  async prepareContactDelete(
    input: ContactDeleteRequest,
  ): Promise<ContactDeletePrepareResponse> {
    this.allow("google.contacts.contact.delete");
    const tokens = await this.ensureWriteToken(
      "google.contacts.contact.delete",
      hasContactsWriteAccess,
    );
    const resourceName = stringOr(input.resourceName).trim();
    if (!resourceName) throw new ValidationError("resourceName is required");
    const existing = await this.deps.contacts.getContact(tokens.accessToken, resourceName);
    if (!existing) throw new NotFoundError(`Contact "${resourceName}" not found.`);
    const before = contactToView(existing);
    const payload = {
      resourceName,
      before,
      warning: "permanent-delete" as const,
    };
    const target = `google:contacts:${resourceName}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.contacts.contact.delete",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `DELETE contact ${before.givenName} ${before.familyName}.`,
      target,
      payloadPreview: renderContactPreview(before, null, "PERMANENT DELETE"),
    });
    const inflight = { resourceName };
    return this.recordPrepare<ContactDeletePrepareResponse, typeof inflight>({
      actionClass: "google.contacts.contact.delete",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: { resourceName },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeContactDelete(
    prepareId: string,
    approvalId: string,
  ): Promise<ContactDeleteExecuteResponse> {
    this.allow("google.contacts.contact.delete");
    return this.executeMedHighAction<{ resourceName: string }, { resourceName: string }>({
      prepareId,
      approvalId,
      actionClass: "google.contacts.contact.delete",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const result = await this.deps.contacts.deleteContact(accessToken, inflight.resourceName);
        return {
          providerResourceId: result.resourceName,
          auditDetail: { resourceName: result.resourceName },
          result,
        };
      },
    });
  }

  // =========================================================================
  // Internals
  // =========================================================================


}
