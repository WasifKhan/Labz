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

import { GoogleDrivePermissionsMutationService } from "./drive-permissions.js";
import { GoogleMutationsBase } from "./helpers.js";
import { calendarToView, canonicalize, classifyCalendarModifyAction, computeLinkShareTransition, contactToView, decodeBody, diffContactFields, isLikelyEmail, normalizeAttendee, renderCalendarPreview, renderContactPreview, renderEmailPreview, renderPermissionPreview, sanitizeContactEmails, sanitizeContactOrgs, sanitizeContactPhones, sanitizePermission, sanitizeStringArray, sha256Hex, sha256HexBytes, stringOr, summarizeCalendarChange, summarizeDocsRequests } from "./helpers.js";

export class GoogleDocsEditsMutationService extends GoogleDrivePermissionsMutationService {
  async prepareDocsDocumentModify(
    input: DocsDocumentModifyRequest,
  ): Promise<DocsDocumentModifyPrepareResponse> {
    this.allow("google.docs.document.modify");
    const tokens = await this.ensureWriteToken("google.docs.document.modify", hasDocsWriteAccess);
    const documentId = stringOr(input.documentId).trim();
    if (!documentId) throw new ValidationError("documentId is required");
    if (!Array.isArray(input.requests) || input.requests.length === 0) {
      throw new ValidationError("requests must be a non-empty array");
    }
    const existing = await this.deps.docs.getDocument(tokens.accessToken, documentId);
    if (!existing) throw new NotFoundError(`Doc "${documentId}" not found.`);
    const summary = summarizeDocsRequests(input.requests);
    const beforeHash = sha256Hex(canonicalize(existing.body?.content ?? []));
    const payload = {
      documentId,
      title: existing.title,
      structuralChangeSummary: summary,
      requestCount: input.requests.length,
      beforeContentHash: beforeHash,
    };
    const target = `google:docs:document:${documentId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.docs.document.modify",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Edit Doc "${existing.title}".`,
      target,
      payloadPreview: [
        `Document: ${existing.title}`,
        `Request count: ${input.requests.length}`,
        `Structural summary: ${summary}`,
      ].join("\n"),
    });
    const inflight = { documentId, requests: input.requests };
    return this.recordPrepare<DocsDocumentModifyPrepareResponse, typeof inflight>({
      actionClass: "google.docs.document.modify",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        documentId,
        requestCount: input.requests.length,
        structuralSummary: summary,
        beforeContentHash: beforeHash,
      },
      inflight,
      publicPayload: payload,
      beforeHash,
      structuralSummary: summary,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDocsDocumentModify(
    prepareId: string,
    approvalId: string,
  ): Promise<DocsDocumentModifyExecuteResponse> {
    this.allow("google.docs.document.modify");
    return this.executeMedHighAction<
      { documentId: string; requests: Array<Record<string, unknown>> },
      { documentId: string; replyCount: number; afterContentHash: string }
    >({
      prepareId,
      approvalId,
      actionClass: "google.docs.document.modify",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const res = await this.deps.docs.modifyDocument(accessToken, inflight.documentId, {
          requests: inflight.requests,
        });
        // Re-read for the after-hash. Failures here do not roll back
        // the modify; the audit entry records what we observed.
        const after = await this.deps.docs.getDocument(accessToken, inflight.documentId).catch(() => null);
        const afterHash = after?.body
          ? sha256Hex(canonicalize(after.body.content))
          : sha256Hex("");
        return {
          providerResourceId: res.documentId,
          auditDetail: {
            documentId: res.documentId,
            replyCount: res.replies.length,
            beforeContentHash: ctx.beforeHash ?? null,
            afterContentHash: afterHash,
            structuralSummary: ctx.structuralSummary ?? null,
          },
          result: {
            documentId: res.documentId,
            replyCount: res.replies.length,
            afterContentHash: afterHash,
          },
        };
      },
    });
  }

  // =========================================================================
  // Contacts create / modify / delete
  // =========================================================================


}
