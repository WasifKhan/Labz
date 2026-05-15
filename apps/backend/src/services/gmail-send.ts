import { randomUUID } from "node:crypto";
import type {
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestion,
  GmailRecipientSuggestionsResponse,
  GmailReplyContext,
  GmailSendDraft,
  GmailSendResponse,
} from "@waz/contracts";

import { ApprovalRequiredError, ForbiddenError, NotFoundError, ServiceUnavailableError, UpstreamError, ValidationError } from "../errors.js";
import {
  GOOGLE_SCOPE_GMAIL_MODIFY,
  GmailClient,
  GoogleOAuthClient,
  OAuthUpstreamError,
  hasGmailReadAccess,
  hasGmailSendAccess,
  type TokenStore,
} from "../providers/google/index.js";

import type { ApprovalsService } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import { authorize } from "./permissions.js";

/**
 * Gmail send service — ADR-0006.
 *
 * Two-stage flow:
 *   1. prepareSend → validates, opens an approval, stores the draft
 *      locally (in-process only). NEVER touches Gmail.
 *   2. send       → consumes the granted approval, calls Gmail
 *      users.messages.send, and records the outcome.
 *
 * Bounded blast radius (ADR-0006 §7):
 *   - plain-text, single-recipient
 *   - subject + body length-capped
 *   - no CC/BCC, no HTML, no attachments
 *   - local rate-limit: 10 prepare calls / rolling 60s
 *
 * Audit/log discipline:
 *   - The body itself is never written to the audit log. Only its
 *     character length, the recipient address, and the subject line
 *     are recorded.
 */

const MAX_RECIPIENT_LENGTH = 254;
const MAX_SUBJECT_LENGTH = 256;
const MAX_BODY_LENGTH = 16_000;
const PREPARE_RATE_WINDOW_MS = 60_000;
const PREPARE_RATE_MAX = 10;

interface InternalDraft extends GmailSendDraft {
  /** Approval consumed flag — set on the first successful execute. */
  consumedAt: string | null;
  /** Reply threading context — passed through to Gmail at send time. */
  reply: GmailReplyContext | null;
}

export interface GmailSendDependencies {
  oauth: GoogleOAuthClient | null;
  tokenStore: TokenStore;
  gmail: GmailClient;
  approvals: ApprovalsService;
  audit: AuditLog;
  /** Best-effort identity getter; reuses GoogleService's cache when possible. */
  resolveSenderEmail: () => Promise<string | null>;
}

export class GmailSendService {
  private readonly drafts = new Map<string, InternalDraft>();
  private prepareTimestamps: number[] = [];

  constructor(private readonly deps: GmailSendDependencies) {}

  // ---- Recipient suggestions ----------------------------------------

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

  // ---- Prepare send -------------------------------------------------

  async prepareSend(
    input: GmailPrepareSendRequest,
  ): Promise<GmailPrepareSendResponse> {
    this.allow("google.gmail.send.prepare");
    this.enforceRateLimit();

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

    const validation = validatePrepareInput(input);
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
      payloadPreview: buildApprovalPreview({
        from,
        to: validation.to,
        subject,
        text: validation.text,
        replyThreadId: reply?.threadId ?? null,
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
        // The body itself is NEVER recorded here.
      },
    });

    const draft: InternalDraft = {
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
      consumedAt: null,
      reply,
    };
    this.drafts.set(draftId, draft);

    return {
      draft: toPublic(draft),
      warnings: [...validation.warnings, ...subjectWarnings],
      timestamp: now,
    };
  }

  // ---- Execute send -------------------------------------------------

  async send(draftId: string, approvalId: string): Promise<GmailSendResponse> {
    this.allow("google.gmail.send.execute");
    const draft = this.drafts.get(draftId);
    if (!draft) {
      throw new NotFoundError(`Draft "${draftId}" not found.`);
    }
    if (draft.state === "sent") {
      // Idempotency: surface the already-sent state rather than re-sending.
      return {
        draft: toPublic(draft),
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
        detail: { draftId, approvalState: approval.state },
      });
      const updated = this.transition(draft, {
        state: "approval-denied",
        lastTransitionAuditId: entry.id,
      });
      return {
        draft: toPublic(updated),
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
    try {
      const result = await this.deps.gmail.sendPlainText(tokens.accessToken, {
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
        },
      });
      const updated = this.transition(draft, {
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
        draft: toPublic(updated),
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
        },
      });
      const updated = this.transition(draft, {
        state: "failed",
        failureReason: summary,
        lastTransitionAuditId: entry.id,
      });
      return {
        draft: toPublic(updated),
        sent: false,
        auditId: entry.id,
        reason: `Send failed: ${summary}`,
      };
    }
  }

  // ---- Helpers ------------------------------------------------------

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
    return [...this.drafts.values()]
      .sort((a, b) => b.preparedAt.localeCompare(a.preparedAt))
      .map(toPublic);
  }

  getDraft(id: string): GmailSendDraft | null {
    const d = this.drafts.get(id);
    return d ? toPublic(d) : null;
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision === "deny") {
      throw new ForbiddenError(`Action "${actionClass}" denied: ${outcome.reason}`);
    }
    // 'require-approval' is fine; the prepare/send flow issues approvals explicitly.
  }

  private enforceRateLimit(): void {
    const now = Date.now();
    this.prepareTimestamps = this.prepareTimestamps.filter(
      (t) => now - t < PREPARE_RATE_WINDOW_MS,
    );
    if (this.prepareTimestamps.length >= PREPARE_RATE_MAX) {
      throw new ValidationError(
        `Too many prepare-send calls (>${PREPARE_RATE_MAX}/min). Slow down.`,
      );
    }
    this.prepareTimestamps.push(now);
  }

  private transition(
    draft: InternalDraft,
    patch: Partial<InternalDraft>,
  ): InternalDraft {
    const next: InternalDraft = {
      ...draft,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.drafts.set(draft.id, next);
    return next;
  }
}

function toPublic(draft: InternalDraft): GmailSendDraft {
  // Strip internal-only fields; clients don't need them.
  const { consumedAt: _consumedAt, reply: _reply, ...rest } = draft;
  void _consumedAt;
  void _reply;
  return rest;
}

function isLikelyEmail(value: string): boolean {
  return /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value);
}

function validatePrepareInput(input: GmailPrepareSendRequest): {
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

function buildApprovalPreview(args: {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyThreadId?: string | null;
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
  lines.push("", bodyPreview);
  return lines.join("\n");
}

function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}
