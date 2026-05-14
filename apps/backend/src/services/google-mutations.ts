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
} from "@waz/contracts";

import {
  ApprovalRequiredError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UpstreamError,
  ValidationError,
} from "../errors.js";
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
} from "../providers/google/index.js";

import type { ApprovalsService } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import { authorize, describeAction } from "./permissions.js";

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
  /** Resolves the connected account's primary email (Wasif identity pin). */
  resolveSenderEmail: () => Promise<string | null>;
}

export class GoogleMutationsService {
  private readonly prepares = new Map<string, InternalPrepare<unknown>>();

  constructor(private readonly deps: GoogleMutationsDependencies) {}

  // =========================================================================
  // Gmail draft create
  // =========================================================================

  async prepareDraftCreate(
    input: GmailDraftCreateRequest,
  ): Promise<GmailDraftPrepareResponse> {
    this.allow("google.gmail.draft.create");
    const tokens = await this.ensureWriteToken("google.gmail.draft.create", hasGmailWriteAccess);
    const to = stringOr(input.to).trim();
    const subject = stringOr(input.subject).trim();
    const text = stringOr(input.text);
    if (!to) throw new ValidationError("to is required");
    if (!isLikelyEmail(to)) throw new ValidationError("to must be a valid email address");
    if (text.length === 0) throw new ValidationError("text is required");
    if (text.length > 16_000) throw new ValidationError("text must be <= 16000 characters");
    if (subject.length > 256) throw new ValidationError("subject must be <= 256 characters");

    const from = await this.requireSender();
    const warnings: string[] = [];
    const effectiveSubject =
      subject.length > 0
        ? subject
        : `Draft from Waz · ${new Date().toISOString().slice(0, 16)}Z`;
    if (subject.length === 0) warnings.push("Subject was empty; a default was applied.");

    const target = `google:gmail:draft:${to}`;
    const previewPayload = {
      from,
      to,
      subject: effectiveSubject,
      body: text,
      bodyLength: text.length,
    };
    const approval = this.deps.approvals.create({
      actionClass: "google.gmail.draft.create",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Create a Gmail draft from ${from} to ${to}.`,
      target,
      payloadPreview: renderEmailPreview(previewPayload),
    });
    const inflight = { from, to, subject: effectiveSubject, text, accessToken: tokens.accessToken };
    return this.recordPrepare<GmailDraftPrepareResponse, typeof inflight>({
      actionClass: "google.gmail.draft.create",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        to,
        subjectLength: effectiveSubject.length,
        bodyLength: text.length,
      },
      inflight,
      publicPayload: previewPayload,
      build: (envelope) => ({
        prepare: envelope,
        payload: previewPayload,
        warnings,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDraftCreate(
    prepareId: string,
    approvalId: string,
  ): Promise<GmailDraftExecuteResponse> {
    this.allow("google.gmail.draft.create");
    return this.executeMedHighAction<
      { from: string; to: string; subject: string; text: string; accessToken: string },
      { draftId: string; messageId: string; threadId: string }
    >({
      prepareId,
      approvalId,
      actionClass: "google.gmail.draft.create",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const result = await this.deps.gmail.createDraft(accessToken, {
          from: inflight.from,
          to: inflight.to,
          subject: inflight.subject,
          text: inflight.text,
        });
        return {
          providerResourceId: result.draftId,
          auditDetail: {
            to: inflight.to,
            subjectLength: inflight.subject.length,
            bodyLength: inflight.text.length,
            providerDraftId: result.draftId || null,
            providerMessageId: result.messageId || null,
          },
          result,
        };
      },
    });
  }

  // =========================================================================
  // Gmail label modify
  // =========================================================================

  async prepareLabelModify(
    input: GmailLabelModifyRequest,
  ): Promise<GmailLabelModifyPrepareResponse> {
    this.allow("google.gmail.message.modify-labels");
    const tokens = await this.ensureWriteToken(
      "google.gmail.message.modify-labels",
      hasGmailWriteAccess,
    );
    const messageId = stringOr(input.messageId).trim();
    if (!messageId) throw new ValidationError("messageId is required");
    const add = sanitizeStringArray(input.addLabelIds);
    const remove = sanitizeStringArray(input.removeLabelIds);
    if (add.length === 0 && remove.length === 0) {
      throw new ValidationError("at least one of addLabelIds/removeLabelIds must be non-empty");
    }
    const meta = await this.deps.gmail.getMessageMetadata(tokens.accessToken, messageId);
    if (!meta) throw new NotFoundError(`Gmail message "${messageId}" not found.`);
    const currentLabels: string[] = []; // gmail.getMessageMetadata minimises; we rely on Google to merge.
    const target = `google:gmail:message:${messageId}`;
    const payload = {
      messageId,
      currentLabelIds: currentLabels,
      addLabelIds: add,
      removeLabelIds: remove,
      subject: meta.subject,
    };
    const approval = this.deps.approvals.create({
      actionClass: "google.gmail.message.modify-labels",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Modify labels on message "${meta.subject}".`,
      target,
      payloadPreview: [
        `Message: ${meta.subject}`,
        `Add labels: ${add.join(", ") || "(none)"}`,
        `Remove labels: ${remove.join(", ") || "(none)"}`,
      ].join("\n"),
    });
    const inflight = { messageId, add, remove };
    return this.recordPrepare<GmailLabelModifyPrepareResponse, typeof inflight>({
      actionClass: "google.gmail.message.modify-labels",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        messageId,
        addLabelCount: add.length,
        removeLabelCount: remove.length,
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

  async executeLabelModify(
    prepareId: string,
    approvalId: string,
  ): Promise<GmailLabelModifyExecuteResponse> {
    this.allow("google.gmail.message.modify-labels");
    return this.executeMedHighAction<
      { messageId: string; add: string[]; remove: string[] },
      { messageId: string; labelIds: string[] }
    >({
      prepareId,
      approvalId,
      actionClass: "google.gmail.message.modify-labels",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const result = await this.deps.gmail.modifyMessageLabels(accessToken, inflight.messageId, {
          addLabelIds: inflight.add,
          removeLabelIds: inflight.remove,
        });
        return {
          providerResourceId: result.messageId,
          auditDetail: {
            messageId: result.messageId,
            addLabelCount: inflight.add.length,
            removeLabelCount: inflight.remove.length,
            resultLabelCount: result.labelIds.length,
          },
          result,
        };
      },
    });
  }

  // =========================================================================
  // Gmail message trash / delete
  // =========================================================================

  async prepareMessageTrash(
    input: GmailMessageTrashRequest,
  ): Promise<GmailMessageTrashPrepareResponse> {
    this.allow("google.gmail.message.trash");
    const tokens = await this.ensureWriteToken(
      "google.gmail.message.trash",
      hasGmailWriteAccess,
    );
    const messageId = stringOr(input.messageId).trim();
    if (!messageId) throw new ValidationError("messageId is required");
    const meta = await this.deps.gmail.getMessageMetadata(tokens.accessToken, messageId);
    if (!meta) throw new NotFoundError(`Gmail message "${messageId}" not found.`);
    const target = `google:gmail:message:${messageId}`;
    const payload = {
      messageId,
      subject: meta.subject,
      fromAddress: meta.fromAddress,
      receivedAt: meta.receivedAt,
    };
    const approval = this.deps.approvals.create({
      actionClass: "google.gmail.message.trash",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Move message "${meta.subject}" to Gmail trash.`,
      target,
      payloadPreview: [
        `From: ${meta.fromAddress}`,
        `Subject: ${meta.subject}`,
        `Received: ${meta.receivedAt}`,
        "Action: move to Gmail trash (reversible ~30 days).",
      ].join("\n"),
    });
    const inflight = { messageId };
    return this.recordPrepare<GmailMessageTrashPrepareResponse, typeof inflight>({
      actionClass: "google.gmail.message.trash",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: { messageId, subjectLength: meta.subject.length },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeMessageTrash(
    prepareId: string,
    approvalId: string,
  ): Promise<GmailMessageTrashExecuteResponse> {
    this.allow("google.gmail.message.trash");
    return this.executeMedHighAction<{ messageId: string }, { messageId: string }>({
      prepareId,
      approvalId,
      actionClass: "google.gmail.message.trash",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const result = await this.deps.gmail.trashMessage(accessToken, inflight.messageId);
        return {
          providerResourceId: result.messageId,
          auditDetail: { messageId: result.messageId },
          result,
        };
      },
    });
  }

  async prepareMessageDelete(
    input: GmailMessageDeleteRequest,
  ): Promise<GmailMessageDeletePrepareResponse> {
    this.allow("google.gmail.message.delete");
    const tokens = await this.ensureWriteToken(
      "google.gmail.message.delete",
      hasGmailWriteAccess,
    );
    const messageId = stringOr(input.messageId).trim();
    if (!messageId) throw new ValidationError("messageId is required");
    const meta = await this.deps.gmail.getMessageMetadata(tokens.accessToken, messageId);
    if (!meta) throw new NotFoundError(`Gmail message "${messageId}" not found.`);
    const target = `google:gmail:message:${messageId}`;
    const payload = {
      messageId,
      subject: meta.subject,
      fromAddress: meta.fromAddress,
      receivedAt: meta.receivedAt,
      warning: "permanent-delete" as const,
    };
    const approval = this.deps.approvals.create({
      actionClass: "google.gmail.message.delete",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `PERMANENTLY DELETE message "${meta.subject}".`,
      target,
      payloadPreview: [
        `From: ${meta.fromAddress}`,
        `Subject: ${meta.subject}`,
        `Received: ${meta.receivedAt}`,
        "Action: permanent delete (bypasses trash, irreversible).",
      ].join("\n"),
    });
    const inflight = { messageId };
    return this.recordPrepare<GmailMessageDeletePrepareResponse, typeof inflight>({
      actionClass: "google.gmail.message.delete",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: { messageId, subjectLength: meta.subject.length },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeMessageDelete(
    prepareId: string,
    approvalId: string,
  ): Promise<GmailMessageDeleteExecuteResponse> {
    this.allow("google.gmail.message.delete");
    return this.executeMedHighAction<{ messageId: string }, { messageId: string }>({
      prepareId,
      approvalId,
      actionClass: "google.gmail.message.delete",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const result = await this.deps.gmail.deleteMessage(accessToken, inflight.messageId);
        return {
          providerResourceId: result.messageId,
          auditDetail: { messageId: result.messageId },
          result,
        };
      },
    });
  }

  // =========================================================================
  // Calendar event create / modify / delete
  // =========================================================================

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

    // ADR-0009 §2: when any non-Wasif attendee is present (either now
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
        ? `Modify shared event "${after.summary}" (notifies non-Wasif attendees).`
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
        ? "A cancellation notice will be sent to non-Wasif attendees."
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

  async prepareDriveFileCreate(
    input: DriveFileCreateRequest,
  ): Promise<DriveFileCreatePrepareResponse> {
    this.allow("google.drive.file.create");
    await this.ensureWriteToken("google.drive.file.create", hasDriveWriteAccess);
    const name = stringOr(input.name).trim();
    if (!name) throw new ValidationError("name is required");
    const mimeType = stringOr(input.mimeType).trim();
    if (!mimeType) throw new ValidationError("mimeType is required");
    const { bytes, contentPreview, size } = decodeBody(input.text, input.bytesBase64, mimeType);
    const payload = {
      name,
      mimeType,
      parentId: input.parentId ?? null,
      size,
      contentPreview,
    };
    const target = `google:drive:file:new`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.create",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Create Drive file "${name}".`,
      target,
      payloadPreview: [
        `Name: ${name}`,
        `Mime: ${mimeType}`,
        `Parent: ${input.parentId ?? "(My Drive root)"}`,
        `Size: ${size} bytes`,
        "",
        contentPreview || "(binary content; preview omitted)",
      ].join("\n"),
    });
    const afterHash = bytes ? sha256HexBytes(bytes) : sha256Hex("");
    const inflight = {
      name,
      mimeType,
      parents: input.parentId ? [input.parentId] : undefined,
      bytes,
    };
    return this.recordPrepare<DriveFileCreatePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.create",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        name,
        mimeType,
        parentId: input.parentId ?? null,
        size,
        afterContentHash: afterHash,
      },
      inflight,
      publicPayload: payload,
      afterHash,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileCreate(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileCreateExecuteResponse> {
    this.allow("google.drive.file.create");
    return this.executeMedHighAction<
      { name: string; mimeType: string; parents: string[] | undefined; bytes: Buffer | null },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.create",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const created = await this.deps.drive.createFile(accessToken, {
          name: inflight.name,
          mimeType: inflight.mimeType,
          parents: inflight.parents,
          bytes: inflight.bytes ? new Uint8Array(inflight.bytes) : undefined,
        });
        return {
          providerResourceId: created.id,
          auditDetail: {
            fileId: created.id,
            name: created.name,
            mimeType: created.mimeType,
            size: created.size,
            afterContentHash: ctx.afterHash ?? null,
          },
          result: { fileId: created.id, name: created.name, webViewLink: created.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileUpdateContent(
    input: DriveFileUpdateContentRequest,
  ): Promise<DriveFileUpdateContentPrepareResponse> {
    this.allow("google.drive.file.update-content");
    const tokens = await this.ensureWriteToken(
      "google.drive.file.update-content",
      hasDriveWriteAccess,
    );
    const fileId = stringOr(input.fileId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    const mimeType = stringOr(input.mimeType).trim();
    if (!mimeType) throw new ValidationError("mimeType is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const { bytes, contentPreview, size } = decodeBody(input.text, input.bytesBase64, mimeType);
    const payload = {
      fileId,
      name: existing.name,
      mimeType,
      beforeSize: existing.size,
      afterSize: size,
      contentPreview,
    };
    const target = `google:drive:file:${fileId}`;
    const beforeHash = existing.md5Checksum ?? sha256Hex(`drive:size:${existing.size ?? 0}`);
    const afterHash = bytes ? sha256HexBytes(bytes) : sha256Hex("");
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.update-content",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Replace content of Drive file "${existing.name}".`,
      target,
      payloadPreview: [
        `File: ${existing.name}`,
        `Mime: ${mimeType}`,
        `Before size: ${existing.size ?? "unknown"} bytes`,
        `After size: ${size} bytes`,
        "",
        contentPreview || "(binary content; preview omitted)",
      ].join("\n"),
    });
    const inflight = { fileId, mimeType, bytes };
    return this.recordPrepare<DriveFileUpdateContentPrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.update-content",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        mimeType,
        beforeSize: existing.size,
        afterSize: size,
        beforeContentHash: beforeHash,
        afterContentHash: afterHash,
      },
      inflight,
      publicPayload: payload,
      beforeHash,
      afterHash,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileUpdateContent(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileUpdateContentExecuteResponse> {
    this.allow("google.drive.file.update-content");
    return this.executeMedHighAction<
      { fileId: string; mimeType: string; bytes: Buffer | null },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.update-content",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.updateFileContent(accessToken, inflight.fileId, {
          mimeType: inflight.mimeType,
          bytes: inflight.bytes ? new Uint8Array(inflight.bytes) : undefined,
        });
        return {
          providerResourceId: updated.id,
          auditDetail: {
            fileId: updated.id,
            size: updated.size,
            beforeContentHash: ctx.beforeHash ?? null,
            afterContentHash: ctx.afterHash ?? null,
          },
          result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileRename(
    input: DriveFileRenameRequest,
  ): Promise<DriveFileRenamePrepareResponse> {
    this.allow("google.drive.file.rename");
    const tokens = await this.ensureWriteToken("google.drive.file.rename", hasDriveWriteAccess);
    const fileId = stringOr(input.fileId).trim();
    const newName = stringOr(input.newName).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    if (!newName) throw new ValidationError("newName is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    if (existing.name === newName) {
      throw new ValidationError("newName is identical to current name");
    }
    const payload = { fileId, oldName: existing.name, newName };
    const target = `google:drive:file:${fileId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.rename",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Rename Drive file "${existing.name}" → "${newName}".`,
      target,
      payloadPreview: [`Old: ${existing.name}`, `New: ${newName}`].join("\n"),
    });
    const inflight = { fileId, newName };
    return this.recordPrepare<DriveFileRenamePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.rename",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: { fileId, oldNameLength: existing.name.length, newNameLength: newName.length },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileRename(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileRenameExecuteResponse> {
    this.allow("google.drive.file.rename");
    return this.executeMedHighAction<
      { fileId: string; newName: string },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.rename",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.renameFile(accessToken, inflight.fileId, inflight.newName);
        return {
          providerResourceId: updated.id,
          auditDetail: { fileId: updated.id, name: updated.name },
          result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileMove(
    input: DriveFileMoveRequest,
  ): Promise<DriveFileMovePrepareResponse> {
    this.allow("google.drive.file.move");
    const tokens = await this.ensureWriteToken("google.drive.file.move", hasDriveWriteAccess);
    const fileId = stringOr(input.fileId).trim();
    const newParentId = stringOr(input.newParentId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    if (!newParentId) throw new ValidationError("newParentId is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const payload = {
      fileId,
      name: existing.name,
      oldParentIds: existing.parents,
      newParentId,
    };
    const target = `google:drive:file:${fileId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.move",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Move Drive file "${existing.name}" to folder ${newParentId}.`,
      target,
      payloadPreview: [
        `File: ${existing.name}`,
        `From parents: ${existing.parents.join(", ") || "(root)"}`,
        `To parent: ${newParentId}`,
      ].join("\n"),
    });
    const inflight = {
      fileId,
      addParents: [newParentId],
      removeParents: existing.parents,
    };
    return this.recordPrepare<DriveFileMovePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.move",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        oldParentCount: existing.parents.length,
        newParentId,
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

  async executeDriveFileMove(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileMoveExecuteResponse> {
    this.allow("google.drive.file.move");
    return this.executeMedHighAction<
      { fileId: string; addParents: string[]; removeParents: string[] },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.move",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.moveFile(accessToken, inflight.fileId, {
          addParents: inflight.addParents,
          removeParents: inflight.removeParents,
        });
        return {
          providerResourceId: updated.id,
          auditDetail: {
            fileId: updated.id,
            parents: updated.parents,
          },
          result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileDelete(
    input: DriveFileDeleteRequest,
  ): Promise<DriveFileDeletePrepareResponse> {
    this.allow("google.drive.file.delete");
    const tokens = await this.ensureWriteToken("google.drive.file.delete", hasDriveWriteAccess);
    const fileId = stringOr(input.fileId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const payload = {
      fileId,
      name: existing.name,
      parentIds: existing.parents,
      mimeType: existing.mimeType,
      size: existing.size,
      ownerNote: "Owned by the connected Google account.",
      warning: "drive-trash-not-durable" as const,
    };
    const target = `google:drive:file:${fileId}`;
    const beforeHash = existing.md5Checksum ?? sha256Hex(`drive:size:${existing.size ?? 0}`);
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.delete",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `TRASH Drive file "${existing.name}".`,
      target,
      payloadPreview: [
        `Path: ${existing.parents.join(",") || "(root)"}/${existing.name}`,
        `Mime: ${existing.mimeType}`,
        `Size: ${existing.size ?? "unknown"} bytes`,
        "WARNING: Drive trash is not a durable recovery surface for files.",
      ].join("\n"),
    });
    const inflight = { fileId };
    return this.recordPrepare<DriveFileDeletePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.delete",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        nameLength: existing.name.length,
        size: existing.size,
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

  async executeDriveFileDelete(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileDeleteExecuteResponse> {
    this.allow("google.drive.file.delete");
    return this.executeMedHighAction<{ fileId: string }, { fileId: string }>({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.delete",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.deleteFile(accessToken, inflight.fileId);
        return {
          providerResourceId: updated.id,
          auditDetail: {
            fileId: updated.id,
            beforeContentHash: ctx.beforeHash ?? null,
            trashed: updated.trashed,
          },
          result: { fileId: updated.id },
        };
      },
    });
  }

  // =========================================================================
  // Drive permission modify
  // =========================================================================

  async prepareDrivePermissionModify(
    input: DrivePermissionModifyRequest,
  ): Promise<DrivePermissionModifyPrepareResponse> {
    this.allow("google.drive.permission.modify");
    const tokens = await this.ensureWriteToken(
      "google.drive.permission.modify",
      hasDriveWriteAccess,
    );
    const fileId = stringOr(input.fileId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    const file = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!file) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const current = await this.deps.drive.listPermissions(tokens.accessToken, fileId);
    const currentById = new Map(current.permissions.map((p) => [p.id, p]));

    const add = (input.add ?? []).map(sanitizePermission);
    const remove = sanitizeStringArray(input.remove);
    const updateRoles = (input.updateRoles ?? []).map((u) => {
      // Boundary validation: routes parse untyped JSON, so re-verify the
      // enum here before the audit + approval chain fires.
      if (!DRIVE_PERMISSION_ROLES.has(u.newRole)) {
        throw new ValidationError(
          `Invalid Drive permission role "${String(u.newRole)}"; must be one of owner|organizer|fileOrganizer|writer|commenter|reader.`,
        );
      }
      return {
        permissionId: stringOr(u.permissionId).trim(),
        newRole: u.newRole,
      };
    });

    const diff: DrivePermissionDiff = {
      added: add.map((p) => ({
        type: p.type,
        role: p.role,
        principal:
          p.type === "anyone"
            ? "anyone"
            : p.type === "domain"
              ? p.domain ?? "(domain)"
              : p.emailAddress ?? "(unknown principal)",
      })),
      removed: remove.map((id) => {
        const existing = currentById.get(id);
        return {
          permissionId: id,
          // ADR-0009 §5: principals removed are recorded by internal
          // opaque id when available. We surface the original
          // emailAddress to the approval card (operator needs it)
          // but the audit log only sees the permission id.
          principal: existing?.emailAddress ?? existing?.domain ?? `permission:${id}`,
          role: existing?.role ?? "(unknown)",
        };
      }),
      roleChanges: updateRoles.map((u) => {
        const existing = currentById.get(u.permissionId);
        return {
          permissionId: u.permissionId,
          principal: existing?.emailAddress ?? existing?.domain ?? `permission:${u.permissionId}`,
          fromRole: existing?.role ?? "(unknown)",
          toRole: u.newRole,
        };
      }),
      linkShareTransition: computeLinkShareTransition(current.permissions, add, remove),
    };

    if (
      diff.added.length === 0 &&
      diff.removed.length === 0 &&
      diff.roleChanges.length === 0
    ) {
      throw new ValidationError("permission modify request must include at least one change");
    }

    const payload = {
      fileId,
      fileName: file.name,
      diff,
    };
    const target = `google:drive:file:${fileId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.permission.modify",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `Modify Drive ACL on "${file.name}".`,
      target,
      payloadPreview: renderPermissionPreview(file.name, diff),
    });
    const inflight = { fileId, add, remove, updateRoles, sendNotificationEmail: input.sendNotificationEmail };
    return this.recordPrepare<DrivePermissionModifyPrepareResponse, typeof inflight>({
      actionClass: "google.drive.permission.modify",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        // ADR-0009 §5: counts + structural diff. Email addresses for
        // additions are surfaced (the ACL records them anyway).
        added: diff.added.map((a) => ({ type: a.type, role: a.role, principal: a.principal })),
        removedPermissionIds: diff.removed.map((r) => r.permissionId),
        roleChanges: diff.roleChanges.map((r) => ({
          permissionId: r.permissionId,
          fromRole: r.fromRole,
          toRole: r.toRole,
        })),
        linkShareTransition: diff.linkShareTransition,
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

  async executeDrivePermissionModify(
    prepareId: string,
    approvalId: string,
  ): Promise<DrivePermissionModifyExecuteResponse> {
    this.allow("google.drive.permission.modify");
    return this.executeMedHighAction<
      {
        fileId: string;
        add: DrivePermissionInput[];
        remove: string[];
        updateRoles: Array<{ permissionId: string; newRole: DrivePermissionInput["role"] }>;
        sendNotificationEmail: boolean | undefined;
      },
      { fileId: string; permissionCount: number }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.permission.modify",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const after = await this.deps.drive.modifyPermissions(accessToken, inflight.fileId, {
          add: inflight.add,
          remove: inflight.remove,
          updateRoles: inflight.updateRoles.map((u) => ({
            permissionId: u.permissionId,
            role: u.newRole,
          })),
          sendNotificationEmail: inflight.sendNotificationEmail,
        });
        return {
          providerResourceId: inflight.fileId,
          auditDetail: {
            fileId: inflight.fileId,
            permissionCount: after.permissions.length,
            addedCount: inflight.add.length,
            removedCount: inflight.remove.length,
            roleChangeCount: inflight.updateRoles.length,
          },
          result: { fileId: inflight.fileId, permissionCount: after.permissions.length },
        };
      },
    });
  }

  // =========================================================================
  // Docs document modify
  // =========================================================================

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

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision === "deny") {
      throw new ForbiddenError(`Action "${actionClass}" denied: ${outcome.reason}`);
    }
    // 'require-approval' is fine; the prepare flow issues the approval explicitly.
  }

  private async ensureWriteToken(
    actionClass: string,
    scopeCheck: (scopes: string[]) => boolean,
  ): Promise<StoredTokens> {
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError(
        "Google OAuth is not configured. Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.",
      );
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError(
        "Google is not connected. Visit /api/google/auth/url to start consent.",
      );
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!scopeCheck(scopes)) {
      throw new ServiceUnavailableError(
        `Stored token is missing the write scope required by ${actionClass} (ADR-0009 §1). Re-run consent.`,
      );
    }
    return tokens;
  }

  private async refreshAccessToken(): Promise<string> {
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError("Google OAuth is not configured.");
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError("Google is not connected.");
    }
    return tokens.accessToken;
  }

  private async requireSender(): Promise<string> {
    const from = await this.deps.resolveSenderEmail();
    if (!from) {
      throw new ServiceUnavailableError(
        "Could not resolve the connected Google account's email address. Check /api/google/status.",
      );
    }
    return from;
  }

  /**
   * Record the prepare envelope, append the prepare audit entry,
   * and build the public response.
   */
  private recordPrepare<TResponse, TInflight>(args: {
    actionClass: string;
    riskClass: RiskClass;
    reversibility: Reversibility;
    target: string;
    approvalId: string;
    auditDetail: Record<string, unknown>;
    inflight: TInflight;
    publicPayload: unknown;
    beforeHash?: string;
    afterHash?: string;
    structuralSummary?: string;
    build: (envelope: GoogleMutationPrepareEnvelope) => TResponse;
  }): TResponse {
    const prepareId = `gprep-${randomUUID()}`;
    const preparedAt = Date.now();
    const preparedAtIso = new Date(preparedAt).toISOString();
    const entry = this.deps.audit.append({
      actor: `backend.services.google.${actorSurface(args.actionClass)}`,
      actionClass: `${args.actionClass}.prepare`,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      target: args.target,
      outcome: "success",
      approvalId: args.approvalId,
      detail: {
        prepareId,
        ...args.auditDetail,
      },
    });
    const envelope: GoogleMutationPrepareEnvelope = {
      prepareId,
      state: "prepared",
      approvalId: args.approvalId,
      preparedAt: preparedAtIso,
      updatedAt: preparedAtIso,
      preparedAuditId: entry.id,
      lastTransitionAuditId: entry.id,
      providerResourceId: null,
      failureReason: null,
    };
    const stored: InternalPrepare<TInflight> = {
      prepareId,
      actionClass: args.actionClass,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      approvalId: args.approvalId,
      preparedAt,
      preparedAtIso,
      preparedAuditId: entry.id,
      lastTransitionAuditId: entry.id,
      inflight: args.inflight,
      publicPayload: args.publicPayload,
      state: "prepared",
      providerResourceId: null,
      failureReason: null,
      consumedAt: null,
      target: args.target,
      beforeHash: args.beforeHash,
      afterHash: args.afterHash,
      structuralSummary: args.structuralSummary,
    };
    this.prepares.set(prepareId, stored as InternalPrepare<unknown>);
    return args.build(envelope);
  }

  /**
   * Shared execute path: validates the prepare/approval pair, runs
   * `perform`, and emits the execute-side audit entry.
   */
  private async executeMedHighAction<TInflight, TResult>(args: {
    prepareId: string;
    approvalId: string;
    actionClass: string;
    riskClass: RiskClass;
    reversibility: Reversibility;
    perform: (
      inflight: TInflight,
      ctx: { beforeHash?: string; afterHash?: string; structuralSummary?: string },
    ) => Promise<{
      providerResourceId: string | null;
      auditDetail: Record<string, unknown>;
      result: TResult;
    }>;
  }): Promise<GoogleMutationExecuteEnvelope<TResult>> {
    const prepare = this.prepares.get(args.prepareId) as InternalPrepare<TInflight> | undefined;
    if (!prepare) throw new NotFoundError(`prepare "${args.prepareId}" not found`);
    if (prepare.actionClass !== args.actionClass) {
      throw new ForbiddenError(
        `prepare "${args.prepareId}" does not gate ${args.actionClass}.`,
      );
    }
    if (prepare.state === "executed") {
      // Idempotency.
      const envelope = toEnvelope(prepare);
      return {
        prepare: envelope,
        executed: true,
        auditId: prepare.lastTransitionAuditId,
        reason: "prepare was already executed.",
        result: null,
      };
    }
    if (prepare.consumedAt) {
      throw new ForbiddenError("prepare approval has already been consumed.");
    }
    if (prepare.approvalId !== args.approvalId) {
      throw new ForbiddenError(
        "approvalId does not match the prepare. Prepare a new envelope if the approval is stale.",
      );
    }
    if (Date.now() - prepare.preparedAt > PREPARE_TTL_MS) {
      throw new ForbiddenError("prepare envelope expired; prepare a new one.");
    }
    const approval = this.deps.approvals.get(args.approvalId);
    if (!approval) throw new NotFoundError(`Approval "${args.approvalId}" not found.`);
    if (approval.actionClass !== args.actionClass) {
      throw new ForbiddenError(`Approval does not gate ${args.actionClass}.`);
    }
    if (approval.state === "pending") {
      throw new ApprovalRequiredError(
        approval.id,
        "Approval is still pending. Grant it at the approval surface, then retry.",
      );
    }
    if (approval.state === "denied" || approval.state === "expired") {
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: approval.state === "denied" ? "denied" : "timed-out",
        approvalId: args.approvalId,
        detail: { prepareId: args.prepareId, approvalState: approval.state },
      });
      prepare.state = "approval-denied";
      prepare.lastTransitionAuditId = entry.id;
      prepare.consumedAt = new Date().toISOString();
      return {
        prepare: toEnvelope(prepare),
        executed: false,
        auditId: entry.id,
        reason:
          approval.state === "denied"
            ? "Operator denied the action at the approval surface."
            : "Approval expired without a decision.",
        result: null,
      };
    }

    // Mark consumed before the call so a failure cannot retry.
    prepare.consumedAt = new Date().toISOString();

    // First, log the attempt — ADR-0009 §5: prepare → issued → granted → attempt → outcome.
    this.deps.audit.append({
      actor: `backend.services.google.${actorSurface(args.actionClass)}`,
      actionClass: `${args.actionClass}.execute`,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      target: prepare.target,
      outcome: "partial",
      approvalId: args.approvalId,
      detail: { prepareId: args.prepareId, phase: "attempt" },
    });

    try {
      const outcome = await args.perform(prepare.inflight, {
        beforeHash: prepare.beforeHash,
        afterHash: prepare.afterHash,
        structuralSummary: prepare.structuralSummary,
      });
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: "success",
        approvalId: args.approvalId,
        detail: {
          prepareId: args.prepareId,
          phase: "outcome",
          providerResourceId: outcome.providerResourceId,
          ...outcome.auditDetail,
        },
      });
      prepare.state = "executed";
      prepare.providerResourceId = outcome.providerResourceId;
      prepare.lastTransitionAuditId = entry.id;
      return {
        prepare: toEnvelope(prepare),
        executed: true,
        auditId: entry.id,
        reason: `Executed ${args.actionClass}.`,
        result: outcome.result,
      };
    } catch (err) {
      const summary = errorSummary(err);
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: "failure",
        approvalId: args.approvalId,
        detail: {
          prepareId: args.prepareId,
          phase: "outcome",
          error: summary,
        },
      });
      prepare.state = "failed";
      prepare.failureReason = summary;
      prepare.lastTransitionAuditId = entry.id;
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`);
      }
      throw err;
    }
  }
}

// =========================================================================
// Helpers
// =========================================================================

function toEnvelope<T>(p: InternalPrepare<T>): GoogleMutationPrepareEnvelope {
  return {
    prepareId: p.prepareId,
    state: p.state,
    approvalId: p.approvalId,
    preparedAt: p.preparedAtIso,
    updatedAt: new Date().toISOString(),
    preparedAuditId: p.preparedAuditId,
    lastTransitionAuditId: p.lastTransitionAuditId,
    providerResourceId: p.providerResourceId,
    failureReason: p.failureReason,
  };
}

function actorSurface(actionClass: string): string {
  if (actionClass.startsWith("google.gmail.")) return "gmail";
  if (actionClass.startsWith("google.calendar.")) return "calendar";
  if (actionClass.startsWith("google.drive.")) return "drive";
  if (actionClass.startsWith("google.docs.")) return "docs";
  if (actionClass.startsWith("google.contacts.")) return "contacts";
  return "mutations";
}

function stringOr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
}

function isLikelyEmail(value: string): boolean {
  return /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value);
}

function normalizeAttendee(
  a: CalendarAttendeeContract | CalendarAttendeeInput,
  selfEmail: string | null,
): CalendarAttendeeInput {
  const email = stringOr((a as { email?: unknown }).email).trim();
  const displayName = (a as { displayName?: string }).displayName;
  const explicitSelf = Boolean((a as { self?: boolean }).self);
  const matchSelf = selfEmail && email.toLowerCase() === selfEmail;
  return {
    email,
    displayName,
    self: explicitSelf || Boolean(matchSelf),
  };
}

/**
 * Pure classifier for calendar.event.modify attendee-tier split.
 * Returns the high-tier action class iff the resulting attendee set
 * contains any address other than `selfEmail`. Empty attendee sets
 * (self-only by definition) stay on the self-only tier.
 *
 * Inputs are the proposed FINAL attendee set after the modify is
 * applied (not the diff). Comparison is case-insensitive on the
 * local-part-trimmed address.
 *
 * NOTE: ADR-0009 §2 also escalates a modify to the shared tier when
 * the *pre-existing* event already has non-Wasif attendees, even if
 * the modify removes them all — external invitees still see the
 * change (e.g., cancellation notices). This helper covers ONE side
 * of that OR (the post-modify set). Callers that need the full
 * ADR-correct semantics must OR this result with the same
 * classification applied to the current attendee set; see
 * `preparePrepareCalendarEventModify` for the call-site logic.
 */
export function classifyCalendarModifyAction(
  proposedAttendees: readonly string[],
  selfEmail: string,
): "google.calendar.event.modify" | "google.calendar.event.modify.shared" {
  const self = selfEmail.trim().toLowerCase();
  const hasNonSelf = proposedAttendees.some((raw) => {
    const addr = (raw ?? "").trim().toLowerCase();
    if (!addr) return false;
    return addr !== self;
  });
  return hasNonSelf
    ? "google.calendar.event.modify.shared"
    : "google.calendar.event.modify";
}

function calendarToView(
  e: CalendarEventResource,
  selfEmail: string | null,
): CalendarEventView {
  return {
    summary: e.summary,
    description: e.description,
    location: e.location,
    start: e.start as CalendarEventTimeInput,
    end: e.end as CalendarEventTimeInput,
    attendees: e.attendees.map((a) => ({
      // ADR-0009 §5 + contracts/CalendarEventView.attendees docstring:
      // attendee emails are NEVER in the approval payload list — names
      // only. Substitute a structural placeholder when displayName is
      // missing rather than leaking the address. The self check still
      // consults email locally; only the rendered field is redacted.
      displayName: a.displayName ?? "(unnamed attendee)",
      self:
        Boolean(a.self) ||
        Boolean(selfEmail && a.email && a.email.toLowerCase() === selfEmail),
    })),
  };
}

function summarizeCalendarChange(before: CalendarEventView, after: CalendarEventView): string {
  const parts: string[] = [];
  if (before.summary !== after.summary) parts.push("title changed");
  if (before.description !== after.description) parts.push("description changed");
  if (before.location !== after.location) parts.push("location changed");
  if (JSON.stringify(before.start) !== JSON.stringify(after.start)) parts.push("start changed");
  if (JSON.stringify(before.end) !== JSON.stringify(after.end)) parts.push("end changed");
  if (before.attendees.length !== after.attendees.length) {
    parts.push(
      after.attendees.length > before.attendees.length ? "attendees added" : "attendees removed",
    );
  }
  return parts.join("; ") || "no structural change";
}

function renderCalendarPreview(payload: CalendarEventPreparePayload): string {
  const after = payload.after;
  const head = payload.before
    ? `Modify event (${payload.riskTier}): ${after.summary}`
    : `Create event: ${after.summary}`;
  return [
    head,
    `Start: ${after.start.dateTime ?? after.start.date ?? "(unknown)"}`,
    `End:   ${after.end.dateTime ?? after.end.date ?? "(unknown)"}`,
    `Location: ${after.location ?? "(none)"}`,
    `Attendees: ${after.attendees.length}${payload.hasExternalAttendees ? " (includes non-Wasif)" : ""}`,
    `Structural: ${payload.structuralChangeSummary}`,
  ].join("\n");
}

function renderEmailPreview(args: {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
}): string {
  const bodyPreview =
    args.body.length > 800 ? `${args.body.slice(0, 800)}\n…(${args.body.length - 800} more chars)` : args.body;
  return [
    `From: ${args.from}`,
    `To: ${args.to}`,
    `Subject: ${args.subject}`,
    "",
    bodyPreview,
  ].join("\n");
}

function renderPermissionPreview(fileName: string, diff: DrivePermissionDiff): string {
  const lines: string[] = [`File: ${fileName}`];
  if (diff.added.length > 0) {
    lines.push("Adding:");
    for (const a of diff.added) lines.push(`  + ${a.role} → ${a.principal}`);
  }
  if (diff.removed.length > 0) {
    lines.push("Removing:");
    for (const r of diff.removed) lines.push(`  - ${r.role} → ${r.principal}`);
  }
  if (diff.roleChanges.length > 0) {
    lines.push("Role changes:");
    for (const r of diff.roleChanges) {
      lines.push(`  ${r.principal}: ${r.fromRole} → ${r.toRole}`);
    }
  }
  if (diff.linkShareTransition && diff.linkShareTransition !== "none") {
    lines.push(`Link-share: ${diff.linkShareTransition}`);
  }
  return lines.join("\n");
}

// Allowed enum values for Drive ACL fields. TypeScript enforces these at
// compile time but the route (`routes/google.ts`) parses untyped JSON, so
// a malformed request could submit `type: "admin"` or `role: "owner"` and
// rely on Google to reject. Defense-in-depth: throw a ValidationError at
// our boundary before the audit + approval chain even fires.
const DRIVE_PERMISSION_TYPES = new Set<DrivePermissionInput["type"]>([
  "user",
  "group",
  "domain",
  "anyone",
]);
const DRIVE_PERMISSION_ROLES = new Set<DrivePermissionInput["role"]>([
  "owner",
  "organizer",
  "fileOrganizer",
  "writer",
  "commenter",
  "reader",
]);

function sanitizePermission(p: DrivePermissionInput): DrivePermissionInput {
  // Surface trusts inputs after this guard; the route parses untyped JSON
  // so we re-verify the enums here at the boundary.
  if (!DRIVE_PERMISSION_TYPES.has(p.type)) {
    throw new ValidationError(
      `Invalid Drive permission type "${String(p.type)}"; must be one of user|group|domain|anyone.`,
    );
  }
  if (!DRIVE_PERMISSION_ROLES.has(p.role)) {
    throw new ValidationError(
      `Invalid Drive permission role "${String(p.role)}"; must be one of owner|organizer|fileOrganizer|writer|commenter|reader.`,
    );
  }
  return {
    type: p.type,
    role: p.role,
    emailAddress: p.emailAddress?.trim(),
    domain: p.domain?.trim(),
    allowFileDiscovery: p.allowFileDiscovery,
    sendNotificationEmail: p.sendNotificationEmail,
  };
}

function computeLinkShareTransition(
  current: DrivePermissionRecord[],
  add: DrivePermissionInput[],
  remove: string[],
): DrivePermissionDiff["linkShareTransition"] {
  const currentAnyone = current.find((p) => p.type === "anyone");
  const addingAnyone = add.find((p) => p.type === "anyone");
  const removingAnyone = currentAnyone && remove.includes(currentAnyone.id);
  if (addingAnyone && !currentAnyone) {
    return addingAnyone.allowFileDiscovery ? "enable-discoverable" : "enable-restricted";
  }
  if (removingAnyone) return "disable";
  if (!currentAnyone && !addingAnyone) return "none";
  return null;
}

function summarizeDocsRequests(requests: Array<Record<string, unknown>>): string {
  // Coarse structural summary — ADR-0009 §5 forbids logging the
  // full diff text. We tag each request by its top-level key.
  const counts = new Map<string, number>();
  for (const r of requests) {
    const key = Object.keys(r)[0] ?? "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
}

function sanitizeContactEmails(input: ContactCreateRequest["emails"]): ContactView["emails"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((e) => ({ value: stringOr(e?.value).trim(), type: e?.type }))
    .filter((e) => e.value.length > 0);
}
function sanitizeContactPhones(input: ContactCreateRequest["phoneNumbers"]): ContactView["phoneNumbers"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((p) => ({ value: stringOr(p?.value).trim(), type: p?.type }))
    .filter((p) => p.value.length > 0);
}
function sanitizeContactOrgs(input: ContactCreateRequest["organizations"]): ContactView["organizations"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((o) => ({ name: o?.name?.trim(), title: o?.title?.trim() }))
    .filter((o) => o.name || o.title);
}

function contactToView(c: ContactResource): ContactView {
  const [givenName = "", familyName = ""] = c.displayName.split(/\s+/, 2);
  return {
    resourceName: c.resourceName,
    givenName,
    familyName,
    emails: c.emails.map((e) => ({ value: e.value, type: e.type ?? undefined })),
    phoneNumbers: c.phoneNumbers.map((p) => ({ value: p.value, type: p.type ?? undefined })),
    organizations: c.organizations.map((o) => ({
      name: o.name ?? undefined,
      title: o.title ?? undefined,
    })),
    notes: null,
  };
}

function diffContactFields(before: ContactView, after: ContactView): string[] {
  const fields: string[] = [];
  if (before.givenName !== after.givenName || before.familyName !== after.familyName) {
    fields.push("name");
  }
  if (JSON.stringify(before.emails) !== JSON.stringify(after.emails)) fields.push("emails");
  if (JSON.stringify(before.phoneNumbers) !== JSON.stringify(after.phoneNumbers))
    fields.push("phoneNumbers");
  if (JSON.stringify(before.organizations) !== JSON.stringify(after.organizations))
    fields.push("organizations");
  if (before.notes !== after.notes) fields.push("notes");
  return fields;
}

function renderContactPreview(
  before: ContactView | null,
  after: ContactView | null,
  banner?: string,
): string {
  const lines: string[] = [];
  if (banner) lines.push(banner);
  if (before) {
    lines.push("Before:");
    lines.push(`  Name: ${[before.givenName, before.familyName].filter(Boolean).join(" ")}`);
    if (before.emails.length > 0) lines.push(`  Emails: ${before.emails.map((e) => e.value).join(", ")}`);
    if (before.phoneNumbers.length > 0)
      lines.push(`  Phones: ${before.phoneNumbers.map((p) => p.value).join(", ")}`);
  }
  if (after) {
    lines.push("After:");
    lines.push(`  Name: ${[after.givenName, after.familyName].filter(Boolean).join(" ")}`);
    if (after.emails.length > 0) lines.push(`  Emails: ${after.emails.map((e) => e.value).join(", ")}`);
    if (after.phoneNumbers.length > 0)
      lines.push(`  Phones: ${after.phoneNumbers.map((p) => p.value).join(", ")}`);
  }
  return lines.join("\n");
}

function decodeBody(
  text: string | undefined,
  bytesBase64: string | undefined,
  mimeType: string,
): { bytes: Buffer | null; contentPreview: string; size: number } {
  if (bytesBase64) {
    const buf = Buffer.from(bytesBase64, "base64");
    return { bytes: buf, contentPreview: "", size: buf.byteLength };
  }
  if (text !== undefined) {
    const buf = Buffer.from(text, "utf8");
    const preview = text.length > 800 ? `${text.slice(0, 800)}\n…(${text.length - 800} more chars)` : text;
    return { bytes: buf, contentPreview: mimeType.startsWith("text/") ? preview : "", size: buf.byteLength };
  }
  return { bytes: null, contentPreview: "", size: 0 };
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function sha256HexBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}

function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}
