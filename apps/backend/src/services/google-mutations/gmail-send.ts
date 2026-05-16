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
  /** Resolves the connected account's primary email (Wasif identity pin). */
  resolveSenderEmail: () => Promise<string | null>;
}

import { GoogleMutationsBase } from "./helpers.js";
import { calendarToView, canonicalize, classifyCalendarModifyAction, computeLinkShareTransition, contactToView, decodeBody, diffContactFields, isLikelyEmail, normalizeAttendee, renderCalendarPreview, renderContactPreview, renderEmailPreview, renderPermissionPreview, sanitizeContactEmails, sanitizeContactOrgs, sanitizeContactPhones, sanitizePermission, sanitizeStringArray, sha256Hex, sha256HexBytes, stringOr, summarizeCalendarChange, summarizeDocsRequests } from "./helpers.js";
import { AttachmentStageError } from "./attachment-stage.js";
import { parseHandleIds } from "./handle-ids.js";
import { buildMultipartMime } from "./mime-builder.js";
import type { GmailAttachmentPreviewEntry } from "@waz/contracts";

export class GoogleGmailSendMutationService extends GoogleMutationsBase {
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

    // ADR-0030 — bind any attachment handle ids the request carries.
    const handleIds = parseHandleIds(input.attachments);
    const attachmentPreviews = this.bindDraftAttachments(handleIds);

    const target = `google:gmail:draft:${to}`;
    const previewPayload = {
      from,
      to,
      subject: effectiveSubject,
      body: text,
      bodyLength: text.length,
      attachments: attachmentPreviews,
    };
    const approval = this.deps.approvals.create({
      actionClass: "google.gmail.draft.create",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Create a Gmail draft from ${from} to ${to}.`,
      target,
      payloadPreview: renderEmailPreviewWithAttachments(previewPayload),
    });
    const inflight = {
      from,
      to,
      subject: effectiveSubject,
      text,
      accessToken: tokens.accessToken,
      attachmentHandleIds: handleIds,
    };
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
        attachmentCount: handleIds.length,
        attachments: handleIds.map((id) => ({
          handleId: id,
          sha256: this.deps.attachmentStage?.peekDigest(id) ?? null,
        })),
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
      {
        from: string;
        to: string;
        subject: string;
        text: string;
        accessToken: string;
        attachmentHandleIds: string[];
      },
      { draftId: string; messageId: string; threadId: string }
    >({
      prepareId,
      approvalId,
      actionClass: "google.gmail.draft.create",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const handleIds = inflight.attachmentHandleIds ?? [];
        let consumed: ReturnType<NonNullable<typeof this.deps.attachmentStage>["consume"]> = [];
        const release = () => {
          if (!this.deps.attachmentStage) return;
          for (const h of consumed) this.deps.attachmentStage.destroy(h.handleId);
        };
        try {
          if (handleIds.length > 0) {
            if (!this.deps.attachmentStage || !this.deps.attachmentsLive) {
              throw new AttachmentStageError(
                "attachments_not_authorized",
                "Gmail attachments are not authorized in this deployment.",
              );
            }
            consumed = this.deps.attachmentStage.consume(handleIds);
          }
          const result =
            consumed.length === 0
              ? await this.deps.gmail.createDraft(accessToken, {
                  from: inflight.from,
                  to: inflight.to,
                  subject: inflight.subject,
                  text: inflight.text,
                })
              : await this.deps.gmail.createDraftMultipart(accessToken, {
                  from: inflight.from,
                  to: inflight.to,
                  subject: inflight.subject,
                  mimeBody: buildMultipartMime({
                    from: inflight.from,
                    to: inflight.to,
                    subject: inflight.subject,
                    textBody: inflight.text,
                    attachments: consumed.map((h) => ({
                      filename: h.filename,
                      contentType: h.contentType,
                      bytes: h.bytes,
                      sha256: h.sha256,
                    })),
                  }),
                });
          release();
          return {
            providerResourceId: result.draftId,
            auditDetail: {
              to: inflight.to,
              subjectLength: inflight.subject.length,
              bodyLength: inflight.text.length,
              providerDraftId: result.draftId || null,
              providerMessageId: result.messageId || null,
              attachmentCount: consumed.length,
              attachments: consumed.map((h) => ({
                handleId: h.handleId,
                filename: h.filename,
                contentType: h.contentType,
                size: h.size,
                sha256: h.sha256,
              })),
            },
            result,
          };
        } catch (err) {
          release();
          throw err;
        }
      },
    });
  }

  private bindDraftAttachments(handleIds: readonly string[]): GmailAttachmentPreviewEntry[] {
    if (handleIds.length === 0) return [];
    if (!this.deps.attachmentsLive || !this.deps.attachmentStage) {
      throw new AttachmentStageError(
        "attachments_not_authorized",
        "Gmail attachments are not authorized in this deployment (WAZ_GMAIL_ATTACHMENTS_LIVE=false).",
      );
    }
    return this.deps.attachmentStage.bind(handleIds);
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


}

function renderEmailPreviewWithAttachments(args: {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
  attachments: GmailAttachmentPreviewEntry[];
}): string {
  const bodyPreview =
    args.body.length > 800
      ? `${args.body.slice(0, 800)}\n…(${args.body.length - 800} more chars)`
      : args.body;
  const lines = [`From: ${args.from}`, `To: ${args.to}`, `Subject: ${args.subject}`];
  if (args.attachments.length > 0) {
    lines.push("", `Attachments (${args.attachments.length}):`);
    for (const a of args.attachments) {
      lines.push(`  ${a.filename} · ${a.contentType} · ${a.size} B · sha256:${a.sha256Prefix}`);
    }
  }
  lines.push("", bodyPreview);
  return lines.join("\n");
}
