import { randomUUID } from "node:crypto";
import type {
  GmailAttachmentPreviewEntry,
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
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestion,
  GmailRecipientSuggestionsResponse,
  GmailReplyContext,
  GmailSendDraft,
  GmailSendResponse,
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
  GOOGLE_SCOPE_GMAIL_MODIFY,
  OAuthUpstreamError,
  hasGmailReadAccess,
  hasGmailSendAccess,
  hasGmailWriteAccess,
} from "../../providers/google/index.js";

import { authorize } from "../permissions.js";

import { AttachmentStageError } from "./attachment-stage.js";
import { parseHandleIds } from "./handle-ids.js";
import { buildMultipartMime } from "./mime-builder.js";
import { GoogleMutationsBase, isLikelyEmail, sanitizeStringArray, stringOr } from "./helpers.js";

/**
 * Gmail mutation surface — unified per the 2026-05-17 fold of
 * `services/gmail-send.ts` into the canonical mutation surface
 * (apps/backend/CLAUDE.md §11). Hosts every Gmail-side prepare /
 * execute pair plus the legacy ADR-0006 plain-text send path:
 *
 *   - suggestRecipients (low-risk read for the compose UI)
 *   - prepareSend / send (ADR-0006 plain-text send; ADR-0030 attachments)
 *   - prepareDraftCreate / executeDraftCreate (ADR-0009 §2 / ADR-0030)
 *   - prepareLabelModify / executeLabelModify
 *   - prepareMessageTrash / executeMessageTrash
 *   - prepareMessageDelete / executeMessageDelete
 *
 * ADR-0030 §3.1 single-path invariant: `buildMultipartMime` here
 * is the only consumer of the attachment handle store. No other
 * service mints handles or hands bytes to the send path.
 *
 * Audit / log discipline (ADR-0006, ADR-0009 §5, ADR-0030 §5):
 *   - Bodies are NEVER persisted to the audit log; only character
 *     length, recipient address, and subject line are recorded for
 *     the send path.
 *   - Per-attachment metadata persisted on prepare AND execute:
 *     `handleId`, `filename`, `contentType`, `size`, `sha256`
 *     (full digest on execute; sha256 only on prepare since the
 *     filename / size are not yet bound on the prepare side).
 */

// ---- ADR-0006 plain-text send constants ---------------------------------

const MAX_RECIPIENT_LENGTH = 254;
const MAX_SUBJECT_LENGTH = 256;
const MAX_BODY_LENGTH = 16_000;
const PREPARE_RATE_WINDOW_MS = 60_000;
const PREPARE_RATE_MAX = 10;

interface InternalSendDraft extends GmailSendDraft {
  /** Approval consumed flag — set on the first successful execute. */
  consumedAt: string | null;
  /** Reply threading context — passed through to Gmail at send time. */
  reply: GmailReplyContext | null;
  /** ADR-0030 — handle ids the prepare leg bound to this draft. */
  attachmentHandleIds: string[];
}

export class GoogleGmailSendMutationService extends GoogleMutationsBase {
  // ---- ADR-0006 plain-text send state -----------------------------------

  private readonly sendDrafts = new Map<string, InternalSendDraft>();
  private prepareSendTimestamps: number[] = [];

  // =========================================================================
  // ADR-0006 — Recipient suggestions
  // =========================================================================

  async suggestRecipients(
    limit = 25,
  ): Promise<GmailRecipientSuggestionsResponse> {
    this.allow("google.gmail.suggest.recipients");
    const timestamp = new Date().toISOString();
    if (!this.deps.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      return {
        state: "disconnected",
        reason:
          "Google is not connected. Visit /api/google/auth/url to start consent.",
        timestamp,
      };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason:
          "The stored token does not grant Gmail read access. Re-run consent " +
          "to enable recipient suggestions.",
        timestamp,
      };
    }
    try {
      const cap = Math.min(Math.max(Math.floor(limit), 1), 50);
      const { items } = await this.deps.gmail.listRecentInbox(
        tokens.accessToken,
        cap,
      );
      const dedup = new Map<string, GmailRecipientSuggestion>();
      for (const m of items) {
        if (!m.fromAddress) continue;
        const key = m.fromAddress.toLowerCase();
        const existing = dedup.get(key);
        const suggestion: GmailRecipientSuggestion = {
          name: m.fromName || "",
          address: m.fromAddress,
          lastSeenAt: m.receivedAt,
        };
        if (!existing || existing.lastSeenAt < m.receivedAt) {
          dedup.set(key, suggestion);
        }
      }
      const out = [...dedup.values()].sort((a, b) =>
        b.lastSeenAt.localeCompare(a.lastSeenAt),
      );
      const entry = this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.suggest.recipients",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:gmail:primary",
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          resultCount: out.length,
        },
      });
      return {
        state: "connected",
        items: out,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_GMAIL_MODIFY,
        auditId: entry.id,
      };
    } catch (err) {
      this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.suggest.recipients",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:gmail:primary",
        outcome: "failure",
        detail: { error: errorSummary(err) },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`);
      }
      throw err;
    }
  }

  // =========================================================================
  // ADR-0006 — Prepare send (plain-text, fresh-per-call approval)
  // =========================================================================

  async prepareSend(
    input: GmailPrepareSendRequest,
  ): Promise<GmailPrepareSendResponse> {
    this.allow("google.gmail.send.prepare");
    this.enforceSendRateLimit();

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
    if (!hasGmailSendAccess(scopes)) {
      throw new ServiceUnavailableError(
        "Stored token does not grant Gmail send (ADR-0006 / ADR-0009 §1: gmail.modify). " +
          "Re-run consent — Google requires re-consent to grant a new scope.",
      );
    }

    const validation = validatePrepareSendInput(input);
    if (validation.errors.length > 0) {
      throw new ValidationError(validation.errors[0]!, {
        issues: validation.errors,
      });
    }

    const from = await this.deps.resolveSenderEmail();
    if (!from) {
      throw new ServiceUnavailableError(
        "Could not resolve the connected Google account's email address. " +
          "Check /api/google/status.",
      );
    }

    const subject = validation.subject.length > 0
      ? validation.subject
      : `Message from Waz · ${new Date().toISOString().slice(0, 16)}Z`;
    const subjectWarnings = validation.subject.length === 0
      ? ["Subject was empty; a default was applied."]
      : [];

    // ADR-0030 — bind any handle ids the request carries. Refuses when
    // the kill-switch is off; surfaces the same 403 the upload endpoint
    // returns (`attachments_not_authorized`).
    const handleIds = parseHandleIds(input.attachments);
    const attachmentPreviews = this.bindSendAttachments(handleIds);

    const draftId = `gmsend-${randomUUID()}`;
    const reply = input.replyTo ?? null;
    const intent = reply
      ? `Reply in-thread from ${from} to ${validation.to}.`
      : `Send a plain-text email from ${from} to ${validation.to}.`;
    const approval = this.deps.approvals.create({
      actionClass: "google.gmail.send.execute",
      riskClass: "high",
      reversibility: "irreversible",
      intent,
      target: `google:gmail:send:${validation.to}`,
      payloadPreview: buildSendApprovalPreview({
        from,
        to: validation.to,
        subject,
        text: validation.text,
        replyThreadId: reply?.threadId ?? null,
        attachments: attachmentPreviews,
      }),
    });
    const now = new Date().toISOString();
    const preparedEntry = this.deps.audit.append({
      actor: "backend.services.gmail.send",
      actionClass: "google.gmail.send.prepare",
      riskClass: "medium",
      reversibility: "reversible",
      target: `google:gmail:send:${validation.to}`,
      outcome: "success",
      approvalId: approval.id,
      detail: {
        draftId,
        to: validation.to,
        subjectLength: subject.length,
        bodyLength: validation.text.length,
        reply: reply ? { threadId: reply.threadId } : null,
        attachmentCount: handleIds.length,
        // ADR-0030 §5 amendment 11 — per-attachment audit row carries
        // handleId + full sha256 only; never the bytes or filename.
        attachments: handleIds.map((id) => ({
          handleId: id,
          sha256: this.deps.attachmentStage?.peekDigest(id) ?? null,
        })),
        // The body itself is NEVER recorded here.
      },
    });

    const draft: InternalSendDraft = {
      id: draftId,
      state: "prepared",
      from,
      to: validation.to,
      subject,
      body: validation.text,
      bodyLength: validation.text.length,
      approvalId: approval.id,
      preparedAt: now,
      updatedAt: now,
      preparedAuditId: preparedEntry.id,
      lastTransitionAuditId: preparedEntry.id,
      providerMessageId: null,
      failureReason: null,
      threadId: reply?.threadId ?? null,
      attachments: attachmentPreviews,
      consumedAt: null,
      reply,
      attachmentHandleIds: handleIds,
    };
    this.sendDrafts.set(draftId, draft);

    return {
      draft: toPublicSendDraft(draft),
      warnings: [...validation.warnings, ...subjectWarnings],
      timestamp: now,
    };
  }

  private bindSendAttachments(
    handleIds: readonly string[],
  ): GmailAttachmentPreviewEntry[] {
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
  // ADR-0006 — Execute send
  // =========================================================================

  async send(draftId: string, approvalId: string): Promise<GmailSendResponse> {
    this.allow("google.gmail.send.execute");
    const draft = this.sendDrafts.get(draftId);
    if (!draft) {
      throw new NotFoundError(`Draft "${draftId}" not found.`);
    }
    if (draft.state === "sent") {
      // Idempotency: surface the already-sent state rather than re-sending.
      return {
        draft: toPublicSendDraft(draft),
        sent: true,
        auditId: draft.lastTransitionAuditId,
        reason: "Draft was already sent.",
      };
    }
    if (draft.consumedAt) {
      throw new ForbiddenError(
        "Draft approval has already been consumed; prepare a new draft.",
      );
    }
    if (!draft.approvalId || draft.approvalId !== approvalId) {
      throw new ForbiddenError(
        "approvalId does not match the draft. Prepare a new draft if the " +
          "approval is stale.",
      );
    }
    const approval = this.deps.approvals.get(approvalId);
    if (!approval) throw new NotFoundError(`Approval "${approvalId}" not found.`);
    if (approval.actionClass !== "google.gmail.send.execute") {
      throw new ForbiddenError(
        "Approval does not gate google.gmail.send.execute.",
      );
    }
    if (approval.state === "pending") {
      throw new ApprovalRequiredError(
        approval.id,
        "Approval is still pending. Grant it at the approval surface, then retry.",
      );
    }
    if (approval.state === "denied" || approval.state === "expired") {
      const entry = this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.send.execute",
        riskClass: "high",
        reversibility: "irreversible",
        target: `google:gmail:send:${draft.to}`,
        outcome: approval.state === "denied" ? "denied" : "timed-out",
        approvalId,
        detail: {
          draftId,
          approvalState: approval.state,
          attachmentCount: draft.attachmentHandleIds.length,
        },
      });
      // ADR-0030 §4 — handles bound to a denied / expired approval are
      // destroyed immediately rather than leaking until the hard TTL.
      if (this.deps.attachmentStage) {
        for (const id of draft.attachmentHandleIds) {
          this.deps.attachmentStage.destroy(id);
        }
      }
      const updated = this.transitionSendDraft(draft, {
        state: "approval-denied",
        lastTransitionAuditId: entry.id,
      });
      return {
        draft: toPublicSendDraft(updated),
        sent: false,
        auditId: entry.id,
        reason:
          approval.state === "denied"
            ? "Operator denied the send at the approval surface."
            : "Approval expired without a decision.",
      };
    }
    // Granted. Actually send.
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError("Google OAuth is not configured.");
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError("Google is not connected.");
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailSendAccess(scopes)) {
      throw new ServiceUnavailableError(
        "Stored token is missing Gmail send scope (ADR-0006 / ADR-0009 §1).",
      );
    }
    // Mark consumed BEFORE the call so a failure cannot be re-tried
    // against the same approval (high-risk: one approval, one attempt).
    draft.consumedAt = new Date().toISOString();
    // ADR-0030 — resolve handles, build the multipart envelope. On any
    // failure path below we still destroy the handles to honour the
    // zero-fill semantics.
    let consumedHandles: ReturnType<
      NonNullable<typeof this.deps.attachmentStage>["consume"]
    > = [];
    const releaseHandles = () => {
      if (!this.deps.attachmentStage) return;
      for (const h of consumedHandles) this.deps.attachmentStage.destroy(h.handleId);
    };
    try {
      if (draft.attachmentHandleIds.length > 0) {
        if (!this.deps.attachmentStage || !this.deps.attachmentsLive) {
          throw new AttachmentStageError(
            "attachments_not_authorized",
            "Gmail attachments are not authorized in this deployment.",
          );
        }
        consumedHandles = this.deps.attachmentStage.consume(draft.attachmentHandleIds);
      }
      const result =
        consumedHandles.length === 0
          ? await this.deps.gmail.sendPlainText(tokens.accessToken, {
              from: draft.from,
              to: draft.to,
              subject: draft.subject,
              text: draft.body,
              ...(draft.reply
                ? {
                    reply: {
                      threadId: draft.reply.threadId,
                      inReplyToMessageId: draft.reply.inReplyToMessageId,
                      references: draft.reply.references,
                    },
                  }
                : {}),
            })
          : await this.deps.gmail.sendMultipart(tokens.accessToken, {
              from: draft.from,
              to: draft.to,
              subject: draft.subject,
              mimeBody: buildMultipartMime({
                from: draft.from,
                to: draft.to,
                subject: draft.subject,
                textBody: draft.body,
                attachments: consumedHandles.map((h) => ({
                  filename: h.filename,
                  contentType: h.contentType,
                  bytes: h.bytes,
                  sha256: h.sha256,
                })),
                inReplyTo: draft.reply?.inReplyToMessageId,
                references: draft.reply?.references ?? draft.reply?.inReplyToMessageId,
              }),
              ...(draft.reply ? { reply: { threadId: draft.reply.threadId } } : {}),
            });
      const entry = this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.send.execute",
        riskClass: "high",
        reversibility: "irreversible",
        target: `google:gmail:send:${draft.to}`,
        outcome: "success",
        approvalId,
        detail: {
          draftId,
          subjectLength: draft.subject.length,
          bodyLength: draft.bodyLength,
          providerMessageId: result.messageId || null,
          attachmentCount: consumedHandles.length,
          // ADR-0030 §5 amendment 11 — full metadata per attachment
          // on the execute leg so the five-event chain joins cleanly
          // back to the stage entry.
          attachments: consumedHandles.map((h) => ({
            handleId: h.handleId,
            filename: h.filename,
            contentType: h.contentType,
            size: h.size,
            sha256: h.sha256,
          })),
        },
      });
      releaseHandles();
      const updated = this.transitionSendDraft(draft, {
        state: "sent",
        providerMessageId: result.messageId || null,
        lastTransitionAuditId: entry.id,
      });

      // Side effect (best-effort): mark the original as read so the
      // unread inbox view drops it. Send is already audited as success;
      // a failure here is recorded separately and surfaced in `reason`,
      // but never reverses the send outcome.
      let markReadNote = "";
      const sourceMessageId = draft.reply?.sourceMessageId;
      if (sourceMessageId) {
        const markResult = await this.markOriginalRead(
          tokens.accessToken,
          sourceMessageId,
        );
        if (markResult.kind === "failed") {
          markReadNote = ` Original could not be marked read: ${markResult.reason}.`;
        }
      }

      return {
        draft: toPublicSendDraft(updated),
        sent: true,
        auditId: entry.id,
        reason: `Sent to ${draft.to}.${markReadNote}`,
      };
    } catch (err) {
      const summary = errorSummary(err);
      const entry = this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.send.execute",
        riskClass: "high",
        reversibility: "irreversible",
        target: `google:gmail:send:${draft.to}`,
        outcome: "failure",
        approvalId,
        detail: {
          draftId,
          error: summary,
          attachmentCount: consumedHandles.length,
          attachments: consumedHandles.map((h) => ({
            handleId: h.handleId,
            filename: h.filename,
            contentType: h.contentType,
            size: h.size,
            sha256: h.sha256,
          })),
        },
      });
      releaseHandles();
      const updated = this.transitionSendDraft(draft, {
        state: "failed",
        failureReason: summary,
        lastTransitionAuditId: entry.id,
      });
      return {
        draft: toPublicSendDraft(updated),
        sent: false,
        auditId: entry.id,
        reason: `Send failed: ${summary}`,
      };
    }
  }

  // ---- ADR-0006 helpers -------------------------------------------------

  /**
   * Remove the UNREAD label from a message Wasif just replied to.
   * Failures are audited and surfaced to the caller as a structured
   * note; they never roll back the send. Returns `skipped` when the
   * Gmail API reports the message is already read (no UNREAD label
   * in the response), so the caller can stay quiet in that case.
   */
  private async markOriginalRead(
    accessToken: string,
    messageId: string,
  ): Promise<
    | { kind: "ok" }
    | { kind: "skipped" }
    | { kind: "failed"; reason: string }
  > {
    const allow = authorize(
      { kind: "user", id: "wasif" },
      "google.gmail.message.mark-read",
    );
    if (allow.decision === "deny") {
      this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${messageId}`,
        outcome: "denied",
        detail: { reason: allow.reason },
      });
      return { kind: "failed", reason: allow.reason };
    }
    try {
      const result = await this.deps.gmail.modifyMessageLabels(
        accessToken,
        messageId,
        { removeLabelIds: ["UNREAD"] },
      );
      // Gmail's modify response echoes the post-state labels. If UNREAD
      // is still present we treat that as a partial outcome rather than
      // silently claiming success; in practice Gmail returns the
      // modified labels list, so the only way UNREAD survives is if
      // Gmail itself didn't apply the change.
      const stillUnread = result.labelIds.includes("UNREAD");
      this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${messageId}`,
        outcome: stillUnread ? "partial" : "success",
        detail: {
          messageId,
          labelRemoved: "UNREAD",
          stillUnread,
        },
      });
      return stillUnread
        ? { kind: "failed", reason: "Gmail accepted the modify but UNREAD persisted." }
        : { kind: "ok" };
    } catch (err) {
      const summary = errorSummary(err);
      this.deps.audit.append({
        actor: "backend.services.gmail.send",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${messageId}`,
        outcome: "failure",
        detail: { messageId, labelRemoved: "UNREAD", error: summary },
      });
      return { kind: "failed", reason: summary };
    }
  }

  listDrafts(): GmailSendDraft[] {
    return [...this.sendDrafts.values()]
      .sort((a, b) => b.preparedAt.localeCompare(a.preparedAt))
      .map(toPublicSendDraft);
  }

  getDraft(id: string): GmailSendDraft | null {
    const d = this.sendDrafts.get(id);
    return d ? toPublicSendDraft(d) : null;
  }

  private enforceSendRateLimit(): void {
    const now = Date.now();
    this.prepareSendTimestamps = this.prepareSendTimestamps.filter(
      (t) => now - t < PREPARE_RATE_WINDOW_MS,
    );
    if (this.prepareSendTimestamps.length >= PREPARE_RATE_MAX) {
      throw new ValidationError(
        `Too many prepare-send calls (>${PREPARE_RATE_MAX}/min). Slow down.`,
      );
    }
    this.prepareSendTimestamps.push(now);
  }

  private transitionSendDraft(
    draft: InternalSendDraft,
    patch: Partial<InternalSendDraft>,
  ): InternalSendDraft {
    const next: InternalSendDraft = {
      ...draft,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.sendDrafts.set(draft.id, next);
    return next;
  }

  // =========================================================================
  // ADR-0009 §2 — Gmail draft create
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
}

// =========================================================================
// Module-local helpers
// =========================================================================

function toPublicSendDraft(draft: InternalSendDraft): GmailSendDraft {
  // Strip internal-only fields; clients don't need them.
  const {
    consumedAt: _consumedAt,
    reply: _reply,
    attachmentHandleIds: _handles,
    ...rest
  } = draft;
  void _consumedAt;
  void _reply;
  void _handles;
  return rest;
}

function validatePrepareSendInput(input: GmailPrepareSendRequest): {
  errors: string[];
  warnings: string[];
  to: string;
  subject: string;
  text: string;
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!input || typeof input !== "object") {
    return { errors: ["request body must be a JSON object"], warnings, to: "", subject: "", text: "" };
  }
  const to = typeof input.to === "string" ? input.to.trim() : "";
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const text = typeof input.text === "string" ? input.text : "";

  if (!to) errors.push("to is required");
  else if (to.length > MAX_RECIPIENT_LENGTH) errors.push("to is too long");
  else if (!isLikelyEmail(to)) errors.push("to must be a valid email address");
  if (/[\r\n]/.test(to)) errors.push("to must not contain newline characters");

  if (subject.length > MAX_SUBJECT_LENGTH) {
    errors.push(`subject must be <= ${MAX_SUBJECT_LENGTH} characters`);
  }
  if (/[\r\n]/.test(subject)) {
    errors.push("subject must not contain newline characters");
  }

  if (text.length === 0) {
    errors.push("text is required (plain-text body)");
  } else if (text.length > MAX_BODY_LENGTH) {
    errors.push(`text must be <= ${MAX_BODY_LENGTH} characters`);
  }
  return { errors, warnings, to, subject, text };
}

function buildSendApprovalPreview(args: {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyThreadId?: string | null;
  attachments?: GmailAttachmentPreviewEntry[];
}): string {
  const bodyPreview = args.text.length > 800
    ? `${args.text.slice(0, 800)}\n…(${args.text.length - 800} more chars)`
    : args.text;
  const lines = [
    `From: ${args.from}`,
    `To: ${args.to}`,
    `Subject: ${args.subject}`,
  ];
  if (args.replyThreadId) lines.push(`In-Thread: ${args.replyThreadId}`);
  if (args.attachments && args.attachments.length > 0) {
    lines.push("", `Attachments (${args.attachments.length}):`);
    for (const a of args.attachments) {
      lines.push(`  ${a.filename} · ${a.contentType} · ${a.size} B · sha256:${a.sha256Prefix}`);
    }
  }
  lines.push("", bodyPreview);
  return lines.join("\n");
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

function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}
