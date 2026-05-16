import type {
  CalendarEventDetail,
  CalendarEventDetailResponse,
  CalendarSnippetsResponse,
  DriveFileDetail,
  DriveFileDetailResponse,
  DriveFilePreview,
  DriveFilePreviewKind,
  DriveFilePreviewResponse,
  DriveSnippetsResponse,
  GmailMessageDetailResponse,
  GmailSnippetsResponse,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleIdentity,
  GoogleStatusResponse,
} from "@waz/contracts";

import type { AppConfig } from "../../config.js";
import { ServiceUnavailableError, UpstreamError, ValidationError } from "../../errors.js";
import {
  GOOGLE_REQUESTED_SCOPES,
  GOOGLE_SCOPE_CALENDAR,
  GOOGLE_SCOPE_CONTACTS,
  GOOGLE_SCOPE_DOCUMENTS,
  GOOGLE_SCOPE_DRIVE,
  GOOGLE_SCOPE_GMAIL_MODIFY,
  GoogleOAuthClient,
  OAuthScopeWidenedError,
  OAuthUpstreamError,
  CalendarClient,
  ContactsClient,
  DocsClient,
  DriveClient,
  FileTokenStore,
  GmailClient,
  hasCalendarReadAccess,
  hasContactsWriteAccess,
  hasDocsWriteAccess,
  hasDriveReadAccess,
  hasGmailReadAccess,
  hasGmailSendAccess,
  hasGmailWriteAccess,
  hasCalendarWriteAccess,
  hasDriveWriteAccess,
  hasScope,
  type StoredTokens,
  type TokenStore,
} from "../../providers/google/index.js";
import { isContentStreamSupported } from "../../providers/google/surfaces.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import { GmailSendService } from "../gmail-send.js";
import { GoogleMutationsService } from "../google-mutations.js";
import { authorize } from "../permissions.js";

/**
 * Google integration service — foundation slice (ADR-0004).
 *
 * Read-only. The service:
 *   1. Risk-classifies each call via `permissions.authorize`.
 *   2. Loads tokens via the connector seam.
 *   3. Returns minimised snippet shapes to the route layer.
 *   4. Appends an audit-log entry with scope used + result count
 *      (never raw payloads).
 *
 * Failure modes are degraded, not loud:
 *   - Missing OAuth client → `service_unavailable` on connect/callback;
 *     `disconnected` payloads on the snippet endpoints (with a clear
 *     reason in `state.notes`).
 *   - Missing tokens → `disconnected` payloads, never a 5xx.
 *   - Upstream revocation → tokens are cleared, audit entry written,
 *     subsequent snippet calls return `disconnected`.
 */
import { GoogleOAuthFlowService } from "./oauth.js";
import { errorSummary } from "./identity.js";

export class GoogleGmailReadService extends GoogleOAuthFlowService {
  async gmailRecent(
    limit?: number,
    opts: { unreadOnly?: boolean } = {},
  ): Promise<GmailSnippetsResponse> {
    const unreadOnly = Boolean(opts.unreadOnly);
    return this.runSnippet({
      actionClass: "google.gmail.snippet.read",
      // ADR-0009 §1: gmail.modify subsumes gmail.readonly.
      scope: GOOGLE_SCOPE_GMAIL_MODIFY,
      scopeCheck: hasGmailReadAccess,
      target: "google:gmail:primary",
      queryShape: {
        q: unreadOnly ? "in:inbox is:unread" : "in:inbox",
        maxResults: limit ?? 5,
      },
      fetch: async (accessToken) => {
        const { items, partialFailures } = await this.gmail.listRecentInbox(
          accessToken,
          limit,
          { unreadOnly },
        );
        return { items, partialFailures };
      },
    });
  }

  /**
   * Memory-bootstrap helper: fetch Gmail messages with body
   * content so the local memory store can answer personal questions
   * without making Gmail a chat-time dependency. The returned body is
   * never audit-logged here; only counts and message ids are recorded.
   */
  async listGmailMessagesForMemory(
    limit = 10,
  ): Promise<
    | {
        state: "ok";
        items: Array<{
          id: string;
          threadId: string;
          fromName: string;
          fromAddress: string;
          subject: string;
          receivedAt: string;
          snippet: string;
          bodyText: string;
        }>;
        partialFailures: number;
      }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    if (!this.oauth) {
      return { state: "not-configured", reason: "Google OAuth not configured." };
    }
    const access = await this.getAllowedAccessToken("google.gmail.message.read");
    if (access.state !== "ok") {
      return { state: access.state, reason: access.reason };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        state: "scope-missing",
        reason: "The stored token does not include the Gmail scope.",
      };
    }
    const readAll = limit === Number.POSITIVE_INFINITY;
    const { items: snippets, partialFailures } = readAll
      ? await this.gmail.listAllForMemory(tokens.accessToken)
      : await this.gmail.listRecentInbox(tokens.accessToken, limit);
    const items: Array<{
      id: string;
      threadId: string;
      fromName: string;
      fromAddress: string;
      subject: string;
      receivedAt: string;
      snippet: string;
      bodyText: string;
    }> = [];
    let detailFailures = partialFailures;
    for (const s of snippets) {
      try {
        const detail = await this.gmail.getMessageDetail(tokens.accessToken, s.id);
        if (!detail) {
          detailFailures++;
          continue;
        }
        items.push({
          id: detail.id,
          threadId: detail.threadId,
          fromName: detail.from.name,
          fromAddress: detail.from.address,
          subject: detail.subject,
          receivedAt: detail.receivedAt,
          snippet: detail.snippet,
          bodyText: detail.bodyText,
        });
      } catch {
        detailFailures++;
      }
    }
    this.audit.append({
      actor: "backend.services.google.gmail",
      actionClass: "google.gmail.message.read",
      riskClass: "low",
      reversibility: "reversible",
      target: readAll ? "google:gmail:all-memory" : "google:gmail:recent-memory",
      outcome: detailFailures > 0 ? "partial" : "success",
      detail: {
        scope: GOOGLE_SCOPE_GMAIL_MODIFY,
        op: "memory-sync",
        mode: readAll ? "all" : "limited",
        requested: readAll ? "all" : limit,
        discovered: snippets.length,
        fetched: items.length,
        partialFailures: detailFailures,
        messageIds: items.slice(0, 50).map((m) => m.id),
        messageIdCount: items.length,
      },
    });
    return { state: "ok", items, partialFailures: detailFailures };
  }

  async gmailMessageDetail(id: string): Promise<GmailMessageDetailResponse> {
    this.allow("google.gmail.message.read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "Message id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.gmail.message.read");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason:
          "The stored token does not include the Gmail scope. Re-run consent.",
        timestamp,
      };
    }
    try {
      const detail = await this.gmail.getMessageDetail(tokens.accessToken, safeId);
      if (!detail) {
        return {
          state: "not-found",
          reason: `Gmail message "${safeId}" was not found.`,
          timestamp,
        };
      }
      const entry = this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          messageId: safeId,
          threadId: detail.threadId,
          bodyLength: detail.bodyText.length,
          attachments: detail.attachments.length,
        },
      });
      return {
        state: "connected",
        message: detail,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_GMAIL_MODIFY,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.message.read", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, error: errorSummary(err) },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
  }

  /**
   * Remove the UNREAD label from a single message — the "mark as read"
   * affordance wired to the inbox rail row + the message detail view.
   * Low-risk + reversible per the action catalog
   * (`google.gmail.message.mark-read`), so it bypasses the prepare /
   * approval / execute mutation flow. Inherits the gmail.modify scope
   * already granted for the inbox surface.
   */
  async markGmailMessageRead(messageId: string): Promise<import("@waz/contracts").GmailMarkReadResponse> {
    this.allow("google.gmail.message.mark-read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = messageId.trim();
    if (!safeId) {
      throw new ValidationError("messageId is required");
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        messageId: safeId,
        labelIds: [],
        stillUnread: false,
        auditId: "",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.gmail.message.mark-read");
    if (access.state !== "ok") {
      return {
        state: "disconnected",
        messageId: safeId,
        labelIds: [],
        stillUnread: false,
        auditId: "",
        reason: access.reason,
        timestamp,
      };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailWriteAccess(scopes)) {
      return {
        state: "disconnected",
        messageId: safeId,
        labelIds: [],
        stillUnread: false,
        auditId: "",
        reason: "The stored token does not grant Gmail modify access. Re-run consent.",
        timestamp,
      };
    }
    try {
      const result = await this.gmail.modifyMessageLabels(
        tokens.accessToken,
        safeId,
        { removeLabelIds: ["UNREAD"] },
      );
      const stillUnread = result.labelIds.includes("UNREAD");
      const entry = this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: stillUnread ? "partial" : "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          messageId: safeId,
          labelRemoved: "UNREAD",
          stillUnread,
        },
      });
      return {
        state: "connected",
        messageId: result.messageId,
        labelIds: result.labelIds,
        stillUnread,
        auditId: entry.id,
        reason: stillUnread
          ? "Gmail accepted the modify but UNREAD persisted."
          : "Marked as read.",
        timestamp,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.message.mark-read", err);
      if (handled.disconnected) {
        return {
          state: "disconnected",
          messageId: safeId,
          labelIds: [],
          stillUnread: false,
          auditId: "",
          reason: handled.reason,
          timestamp,
        };
      }
      if (err instanceof OAuthUpstreamError && err.status === 404) {
        const entry = this.audit.append({
          actor: "backend.services.google.gmail",
          actionClass: "google.gmail.message.mark-read",
          riskClass: "low",
          reversibility: "reversible",
          target: `google:gmail:message:${safeId}`,
          outcome: "failure",
          detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, error: "not_found" },
        });
        return {
          state: "not-found",
          messageId: safeId,
          labelIds: [],
          stillUnread: false,
          auditId: entry.id,
          reason: `Gmail message "${safeId}" not found.`,
          timestamp,
        };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, error: errorSummary(err) },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
  }

  /**
   * Fetch one attachment's bytes for streaming. The route layer is
   * responsible for the actual HTTP response (Content-Type,
   * Content-Disposition); this method enforces auth + scope, re-reads
   * the message detail so the served MIME type and filename come from
   * Gmail (not from a request param), and audit-logs the call.
   *
   * Returns a discriminated union the route adapter consumes; bytes
   * never appear in the audit log.
   */
  async gmailAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<
    | {
        kind: "ok";
        filename: string;
        mimeType: string;
        size: number;
        bytes: Buffer;
        auditId: string;
      }
    | { kind: "not-connected"; reason: string }
    | { kind: "not-found"; reason: string }
  > {
    this.allow("google.gmail.attachment.read");
    await this.ensureBootstrapped();
    const safeMsg = messageId.trim();
    const safeAtt = attachmentId.trim();
    if (!safeMsg || !safeAtt) {
      return { kind: "not-found", reason: "Message id and attachment id are required." };
    }
    if (!this.oauth) {
      return {
        kind: "not-connected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
      };
    }
    const access = await this.getAllowedAccessToken("google.gmail.attachment.read");
    if (access.state !== "ok") {
      return { kind: "not-connected", reason: access.reason };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        kind: "not-connected",
        reason: "The stored token does not include the Gmail scope. Re-run consent.",
      };
    }

    // Step 1: re-read the message to look up the attachment metadata.
    // The MIME type and filename we serve come from Gmail, never from
    // a request parameter — preventing the route from being coerced
    // into serving arbitrary bytes with an attacker-chosen MIME type.
    let detail;
    try {
      detail = await this.gmail.getMessageDetail(tokens.accessToken, safeMsg);
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.attachment.read", err);
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.attachment.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeMsg}:attachment:${safeAtt}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, stage: "metadata", error: errorSummary(err) },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
    if (!detail) {
      return { kind: "not-found", reason: `Gmail message "${safeMsg}" was not found.` };
    }
    const meta = detail.attachments.find((a) => a.attachmentId === safeAtt);
    if (!meta) {
      return {
        kind: "not-found",
        reason: `No attachment "${safeAtt}" on message "${safeMsg}".`,
      };
    }

    // Step 2: fetch the bytes.
    try {
      const fetched = await this.gmail.getAttachment(
        tokens.accessToken,
        safeMsg,
        safeAtt,
      );
      if (!fetched) {
        return {
          kind: "not-found",
          reason: `Attachment "${safeAtt}" not found upstream.`,
        };
      }
      const entry = this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.attachment.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeMsg}:attachment:${safeAtt}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          messageId: safeMsg,
          attachmentId: safeAtt,
          filename: meta.filename,
          mimeType: meta.mimeType,
          size: fetched.size,
        },
      });
      return {
        kind: "ok",
        filename: meta.filename,
        mimeType: meta.mimeType,
        size: fetched.size,
        bytes: fetched.bytes,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.attachment.read", err);
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.attachment.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeMsg}:attachment:${safeAtt}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, stage: "bytes", error: errorSummary(err) },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
  }


}
