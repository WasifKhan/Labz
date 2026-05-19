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

import { GoogleGmailSendMutationService } from "./gmail-send.js";
import { GoogleMutationsBase } from "./helpers.js";
import { calendarToView, canonicalize, classifyCalendarModifyAction, computeLinkShareTransition, contactToView, decodeBody, diffContactFields, isLikelyEmail, normalizeAttendee, renderCalendarPreview, renderContactPreview, renderEmailPreview, renderPermissionPreview, sanitizeContactEmails, sanitizeContactOrgs, sanitizeContactPhones, sanitizePermission, sanitizeStringArray, sha256Hex, sha256HexBytes, stringOr, summarizeCalendarChange, summarizeDocsRequests } from "./helpers.js";

export { classifyCalendarModifyAction } from "./helpers.js";

export class GoogleCalendarMutationsService extends GoogleGmailSendMutationService {
  async prepareCalendarEventCreate(
    input: CalendarEventCreateRequest,
  ): Promise<CalendarEventCreatePrepareResponse> {
    this.allow("google.calendar.event.create");
    await this.ensureWriteToken("google.calendar.event.create", hasCalendarWriteAccess);
    const summary = stringOr(input.summary).trim();
    if (!summary) throw new ValidationError("summary is required");
    if (!input.start || (!input.start.date && !input.start.dateTime)) {
      throw new ValidationError("start.date or start.dateTime is required");
    }
    if (!input.end || (!input.end.date && !input.end.dateTime)) {
      throw new ValidationError("end.date or end.dateTime is required");
    }
    const senderEmail = (await this.deps.resolveSenderEmail())?.toLowerCase() ?? null;
    const attendees = (input.attendees ?? []).map((a) => normalizeAttendee(a, senderEmail));
    const hasExternal = attendees.some((a) => !a.self);
    // Create operates under the medium-tier action class regardless;
    // the attendee-tier split applies to *modify* per ADR-0009 §2.
    const after: CalendarEventView = {
      summary,
      description: input.description?.trim() || null,
      location: input.location?.trim() || null,
      start: input.start,
      end: input.end,
      attendees: attendees.map((a) => ({
        displayName: a.displayName ?? "(unnamed attendee)",
        self: Boolean(a.self),
      })),
    };
    const payload: CalendarEventPreparePayload = {
      before: null,
      after,
      structuralChangeSummary: "event created",
      hasExternalAttendees: hasExternal,
      riskTier: "self-only",
    };
    const target = "google:calendar:event:new";
    const approval = this.deps.approvals.create({
      actionClass: "google.calendar.event.create",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Create calendar event "${summary}".`,
      target,
      payloadPreview: renderCalendarPreview(payload),
    });
    const eventInput: CalendarEventInput = {
      summary,
      description: input.description,
      location: input.location,
      start: input.start,
      end: input.end,
      attendees: attendees.map((a) => ({
        email: a.email,
        displayName: a.displayName,
        self: a.self,
      })),
    };
    const afterHash = sha256Hex(canonicalize(after));
    const inflight = { eventInput };
    return this.recordPrepare<CalendarEventCreatePrepareResponse, typeof inflight>({
      actionClass: "google.calendar.event.create",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        attendeeCount: attendees.length,
        hasExternalAttendees: hasExternal,
        summaryLength: summary.length,
        afterContentHash: afterHash,
      },
      inflight,
      publicPayload: payload,
      afterHash,
      structuralSummary: "event created",
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeCalendarEventCreate(
    prepareId: string,
    approvalId: string,
  ): Promise<CalendarEventCreateExecuteResponse> {
    this.allow("google.calendar.event.create");
    return this.executeMedHighAction<
      { eventInput: CalendarEventInput },
      { eventId: string; htmlLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.calendar.event.create",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const created = await this.deps.calendar.createEvent(accessToken, inflight.eventInput);
        return {
          providerResourceId: created.id,
          auditDetail: {
            eventId: created.id,
            attendeeCount: created.attendees.length,
            afterContentHash: ctx.afterHash ?? null,
            structuralSummary: ctx.structuralSummary ?? null,
          },
          result: { eventId: created.id, htmlLink: created.htmlLink },
        };
      },
    });
  }

  async prepareCalendarEventModify(
    input: CalendarEventModifyRequest,
  ): Promise<CalendarEventModifyPrepareResponse> {
    // Step 1: low-tier authorize so unknown action classes throw.
    this.allow("google.calendar.event.modify");
    const tokens = await this.ensureWriteToken(
      "google.calendar.event.modify",
      hasCalendarWriteAccess,
    );
    const eventId = stringOr(input.eventId).trim();
    if (!eventId) throw new ValidationError("eventId is required");
    const existing = await this.deps.calendar.getEvent(tokens.accessToken, eventId);
    if (!existing) throw new NotFoundError(`Calendar event "${eventId}" not found.`);
    const senderEmail = (await this.deps.resolveSenderEmail())?.toLowerCase() ?? null;
    const beforeView = calendarToView(existing, senderEmail);
    const proposedAttendees = (input.attendees ?? existing.attendees).map((a) =>
      normalizeAttendee(a, senderEmail),
    );
    const after: CalendarEventView = {
      summary: input.summary?.trim() ?? existing.summary,
      description:
        input.description !== undefined ? input.description?.trim() || null : existing.description,
      location:
        input.location !== undefined ? input.location?.trim() || null : existing.location,
      start: input.start ?? existing.start,
      end: input.end ?? existing.end,
      attendees: proposedAttendees.map((a) => ({
        // ADR-0009 §5 + contracts/CalendarEventView.attendees docstring:
        // attendee emails are NEVER in the approval payload. Substitute
        // a structural placeholder when displayName is missing. The
        // approval card shows attendee count + external-flag; the email
        // is not load-bearing for review.
        displayName: a.displayName ?? "(unnamed attendee)",
        self: Boolean(a.self),
      })),
    };

    // ADR-0009 §2: when any non-Labeeb attendee is present (either now
    // OR after the edit), re-authorize under the .shared action
    // class — high + fresh. The helper covers the post-modify side;
    // the inline `.some((a) => !a.self)` on `beforeView.attendees`
    // covers the carryover-from-current-state side. Behavior is the
    // OR of those two checks, matching the prior inline logic.
    const proposedClass = classifyCalendarModifyAction(
      proposedAttendees.filter((a) => !a.self).map((a) => a.email),
      senderEmail ?? "",
    );
    const beforeHasExternal = beforeView.attendees.some((a) => !a.self);
    const hasExternal =
      proposedClass === "google.calendar.event.modify.shared" || beforeHasExternal;
    const riskTier: "self-only" | "shared" = hasExternal ? "shared" : "self-only";
    const actionClass = hasExternal
      ? "google.calendar.event.modify.shared"
      : "google.calendar.event.modify";
    const descriptor = describeAction(actionClass);
    this.allow(actionClass);

    const structuralSummary = summarizeCalendarChange(beforeView, after);
    const beforeHash = sha256Hex(canonicalize(beforeView));
    const afterHash = sha256Hex(canonicalize(after));

    const payload: CalendarEventPreparePayload = {
      before: beforeView,
      after,
      structuralChangeSummary: structuralSummary,
      hasExternalAttendees: hasExternal,
      riskTier,
    };
    const target = `google:calendar:event:${eventId}`;
    const approval = this.deps.approvals.create({
      actionClass,
      riskClass: descriptor.riskClass,
      reversibility: descriptor.reversibility,
      intent: hasExternal
        ? `Modify shared event "${after.summary}" (notifies non-Labeeb attendees).`
        : `Modify self-only event "${after.summary}".`,
      target,
      payloadPreview: renderCalendarPreview(payload),
    });
    const modification: CalendarEventModification = {
      summary: input.summary,
      description: input.description,
      location: input.location,
      start: input.start,
      end: input.end,
      ...(input.attendees !== undefined
        ? {
            attendees: proposedAttendees.map((a) => ({
              email: a.email,
              displayName: a.displayName,
              self: a.self,
            })),
          }
        : {}),
    };
    const inflight = { eventId, modification };
    return this.recordPrepare<CalendarEventModifyPrepareResponse, typeof inflight>({
      actionClass,
      riskClass: descriptor.riskClass,
      reversibility: descriptor.reversibility,
      target,
      approvalId: approval.id,
      auditDetail: {
        eventId,
        riskTier,
        hasExternalAttendees: hasExternal,
        structuralSummary,
        beforeContentHash: beforeHash,
        afterContentHash: afterHash,
      },
      inflight,
      publicPayload: payload,
      beforeHash,
      afterHash,
      structuralSummary,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeCalendarEventModify(
    prepareId: string,
    approvalId: string,
  ): Promise<CalendarEventModifyExecuteResponse> {
    const prepare = this.prepares.get(prepareId);
    if (!prepare) throw new NotFoundError(`prepare "${prepareId}" not found`);
    // Use the original action class (self-only or .shared) so the
    // execute audit chain matches what was authorized.
    this.allow(prepare.actionClass);
    return this.executeMedHighAction<
      { eventId: string; modification: CalendarEventModification },
      { eventId: string; htmlLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: prepare.actionClass,
      riskClass: prepare.riskClass,
      reversibility: prepare.reversibility,
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.calendar.modifyEvent(
          accessToken,
          inflight.eventId,
          inflight.modification,
        );
        return {
          providerResourceId: updated.id,
          auditDetail: {
            eventId: updated.id,
            structuralSummary: ctx.structuralSummary ?? null,
            beforeContentHash: ctx.beforeHash ?? null,
            afterContentHash: ctx.afterHash ?? null,
          },
          result: { eventId: updated.id, htmlLink: updated.htmlLink },
        };
      },
    });
  }

  async prepareCalendarEventDelete(
    input: CalendarEventDeleteRequest,
  ): Promise<CalendarEventDeletePrepareResponse> {
    this.allow("google.calendar.event.delete");
    const tokens = await this.ensureWriteToken(
      "google.calendar.event.delete",
      hasCalendarWriteAccess,
    );
    const eventId = stringOr(input.eventId).trim();
    if (!eventId) throw new ValidationError("eventId is required");
    const existing = await this.deps.calendar.getEvent(tokens.accessToken, eventId);
    if (!existing) throw new NotFoundError(`Calendar event "${eventId}" not found.`);
    const senderEmail = (await this.deps.resolveSenderEmail())?.toLowerCase() ?? null;
    const beforeView = calendarToView(existing, senderEmail);
    const hasExternalAttendees = beforeView.attendees.some((a) => !a.self);
    const payload = {
      before: beforeView,
      cancellationWarning: hasExternalAttendees
        ? "A cancellation notice will be sent to non-Labeeb attendees."
        : "Self-only event; no external notice will be sent.",
      hasExternalAttendees,
    };
    const target = `google:calendar:event:${eventId}`;
    const beforeHash = sha256Hex(canonicalize(beforeView));
    const approval = this.deps.approvals.create({
      actionClass: "google.calendar.event.delete",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `DELETE calendar event "${beforeView.summary}".`,
      target,
      payloadPreview: [
        `Event: ${beforeView.summary}`,
        `Start: ${beforeView.start.dateTime ?? beforeView.start.date ?? "(unknown)"}`,
        `End: ${beforeView.end.dateTime ?? beforeView.end.date ?? "(unknown)"}`,
        `Attendees: ${beforeView.attendees.length}`,
        payload.cancellationWarning,
      ].join("\n"),
    });
    const inflight = { eventId };
    return this.recordPrepare<CalendarEventDeletePrepareResponse, typeof inflight>({
      actionClass: "google.calendar.event.delete",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        eventId,
        hasExternalAttendees,
        beforeContentHash: beforeHash,
      },
      inflight,
      publicPayload: payload,
      beforeHash,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeCalendarEventDelete(
    prepareId: string,
    approvalId: string,
  ): Promise<CalendarEventDeleteExecuteResponse> {
    this.allow("google.calendar.event.delete");
    return this.executeMedHighAction<{ eventId: string }, { eventId: string }>({
      prepareId,
      approvalId,
      actionClass: "google.calendar.event.delete",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const result = await this.deps.calendar.deleteEvent(accessToken, inflight.eventId);
        return {
          providerResourceId: result.eventId,
          auditDetail: {
            eventId: result.eventId,
            beforeContentHash: ctx.beforeHash ?? null,
          },
          result,
        };
      },
    });
  }

  // =========================================================================
  // Drive create / update / rename / move / delete
  // =========================================================================


}
