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
import { GoogleCalendarReadService } from "./calendar-read.js";
import { DRIVE_CONTENT_CAP_BYTES, DRIVE_PREVIEW_CAP_BYTES, errorSummary, pickPreviewKind } from "./identity.js";

export class GoogleDriveReadService extends GoogleCalendarReadService {
  async findResumeCandidates(
    hint: string,
    limit = 5,
  ): Promise<{
    items: { id: string; name: string; mimeType: string; webViewLink: string | null; modifiedAt: string }[];
    note: string;
    attempted: boolean;
  }> {
    if (!this.oauth) {
      return { items: [], note: "Google OAuth not configured.", attempted: false };
    }
    const access = await this.getAllowedAccessToken("google.drive.snippet.read").catch(() => null);
    if (!access || access.state !== "ok") {
      return {
        items: [],
        note: access?.reason ?? "Google Drive account validation failed.",
        attempted: false,
      };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        items: [],
        note: "Drive scope is missing. Re-run consent to enable resume detection.",
        attempted: false,
      };
    }
    try {
      const { items } = await this.drive.listRecent(tokens.accessToken, 20);
      const lowered = hint.toLowerCase();
      const filtered = items
        .filter((f) => f.name.toLowerCase().includes(lowered))
        .filter((f) => /pdf|word|document|rtf/i.test(f.mimeType))
        .slice(0, limit)
        .map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          webViewLink: f.webViewLink,
          modifiedAt: f.modifiedAt,
        }));
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.snippet.read",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:drive:user",
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          hint,
          scanned: items.length,
          matched: filtered.length,
        },
      });
      return {
        items: filtered,
        note:
          filtered.length === 0
            ? `No Drive files matching "${hint}" found in the recent 20.`
            : `Found ${filtered.length} candidate file(s) named like "${hint}".`,
        attempted: true,
      };
    } catch {
      return {
        items: [],
        note: "Drive lookup failed; falling back to no auto-detection.",
        attempted: true,
      };
    }
  }

  /**
   * Best-effort: find a Gmail message from the connected account
   * whose subject contains `subjectMatch` AND was received after
   * `since` (ISO). Used by the apply-flow to detect confirmation
   * emails after a real submission. Returns null when not connected
   * or when no match is found.
   */
  async listFolderFilesForMemory(
    folderId: string,
    limit: number,
  ): Promise<
    | { state: "ok"; items: Array<{ id: string; name: string; mimeType: string; modifiedAt: string }> }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    if (!this.oauth) {
      return { state: "not-configured", reason: "Google OAuth not configured." };
    }
    const access = await this.getAllowedAccessToken("google.drive.snippet.read");
    if (access.state !== "ok") {
      return { state: access.state, reason: access.reason };
    }
    const tokens = access.tokens;
    if (!tokens) {
      return { state: "not-connected", reason: "Google is not connected." };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "scope-missing",
        reason: "The stored token does not include the Drive scope.",
      };
    }
    const { items } = await this.drive.listFolderFiles(
      tokens.accessToken,
      folderId,
      limit,
    );
    this.audit.append({
      actor: "backend.services.google.drive",
      actionClass: "google.drive.snippet.read",
      riskClass: "low",
      reversibility: "reversible",
      target: `google:drive:folder:${folderId}`,
      outcome: "success",
      detail: {
        scope: GOOGLE_SCOPE_DRIVE,
        op: "list-folder",
        count: items.length,
      },
    });
    return {
      state: "ok",
      items: items.map((f) => ({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        modifiedAt: f.modifiedAt,
      })),
    };
  }

  async listAllDriveFilesForMemory(): Promise<
    | {
        state: "ok";
        items: Array<{
          id: string;
          name: string;
          mimeType: string;
          modifiedAt: string;
          parents: string[];
          isFolder: boolean;
        }>;
      }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    if (!this.oauth) {
      return { state: "not-configured", reason: "Google OAuth not configured." };
    }
    const access = await this.getAllowedAccessToken("google.drive.snippet.read");
    if (access.state !== "ok") {
      return { state: access.state, reason: access.reason };
    }
    const tokens = access.tokens;
    if (!tokens) {
      return { state: "not-connected", reason: "Google is not connected." };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "scope-missing",
        reason: "The stored token does not include the Drive scope.",
      };
    }
    const { items } = await this.drive.listAllEntriesForMemory(tokens.accessToken);
    this.audit.append({
      actor: "backend.services.google.drive",
      actionClass: "google.drive.snippet.read",
      riskClass: "low",
      reversibility: "reversible",
      target: "google:drive:priority-metadata",
      outcome: "success",
      detail: {
        scope: GOOGLE_SCOPE_DRIVE,
        op: "list-prioritization-entries",
        count: items.length,
      },
    });
    return {
      state: "ok",
      items: items.map((f) => ({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        modifiedAt: f.modifiedAt,
        parents: f.parents,
        isFolder: f.isFolder,
      })),
    };
  }

  /**
   * Memory-sync helper (ADR-0021): fetch a size-capped text preview
   * for a Drive file. Reuses the same fetch path the file-preview
   * route exposes, but returns plain values without an envelope so
   * the sync service can call it in a loop.
   */
  async fetchDriveTextForMemory(
    fileId: string,
    mimeType: string,
    capBytes: number,
  ): Promise<{ text: string; truncated: boolean; byteSize: number } | null> {
    if (!this.oauth) return null;
    const access = await this.getAllowedAccessToken("google.drive.file.preview");
    if (access.state !== "ok") return null;
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) return null;
    const fetched = await this.drive.fetchTextPreview(tokens.accessToken, fileId, {
      mimeType,
      capBytes,
    });
    if (!fetched) return null;
    this.audit.append({
      actor: "backend.services.google.drive",
      actionClass: "google.drive.file.preview",
      riskClass: "low",
      reversibility: "reversible",
      target: `google:drive:file:${fileId}`,
      outcome: "success",
      detail: {
        scope: GOOGLE_SCOPE_DRIVE,
        op: "memory-sync-preview",
        mimeType,
        byteSize: fetched.byteSize,
        truncated: fetched.truncated,
      },
    });
    return {
      text: fetched.text,
      truncated: fetched.truncated,
      byteSize: fetched.byteSize,
    };
  }

  async driveRecent(limit?: number): Promise<DriveSnippetsResponse> {
    return this.runSnippet({
      actionClass: "google.drive.snippet.read",
      // ADR-0009 §1: full drive subsumes drive.metadata.readonly.
      scope: GOOGLE_SCOPE_DRIVE,
      scopeCheck: hasDriveReadAccess,
      target: "google:drive:user",
      queryShape: { orderBy: "modifiedTime desc", pageSize: limit ?? 5 },
      fetch: async (accessToken) => {
        const { items } = await this.drive.listRecent(accessToken, limit);
        return { items };
      },
    });
  }

  // ---- Single-item detail reads --------------------------------------

  /**
   * Read one Gmail message in detail. Returns the plain-text body and
   * minimised header / attachment metadata. Body bytes are never
   * written to the audit log; only character length.
   */
  async driveFilePreview(id: string): Promise<DriveFilePreviewResponse> {
    this.allow("google.drive.file.preview");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "File id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.drive.file.preview");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason: "The stored token does not include the Drive scope.",
        timestamp,
      };
    }
    try {
      const resource = await this.drive.getFile(tokens.accessToken, safeId);
      if (!resource) {
        return {
          state: "not-found",
          reason: `Drive file "${safeId}" was not found.`,
          timestamp,
        };
      }
      const previewKind = pickPreviewKind(resource.mimeType);
      if (previewKind === "unsupported") {
        this.audit.append({
          actor: "backend.services.google.drive",
          actionClass: "google.drive.file.preview",
          riskClass: "low",
          reversibility: "reversible",
          target: `google:drive:file:${safeId}`,
          outcome: "denied",
          detail: {
            scope: GOOGLE_SCOPE_DRIVE,
            fileId: safeId,
            mimeType: resource.mimeType,
            reason: "unsupported-mime-type",
          },
        });
        return {
          state: "unsupported",
          reason:
            "Preview not available for this MIME type. Open the file in Drive instead.",
          mimeType: resource.mimeType,
          timestamp,
        };
      }
      const cap = DRIVE_PREVIEW_CAP_BYTES;
      const fetched = await this.drive.fetchTextPreview(
        tokens.accessToken,
        safeId,
        { mimeType: resource.mimeType, capBytes: cap },
      );
      if (!fetched) {
        return {
          state: "unsupported",
          reason: "Preview not available for this file.",
          mimeType: resource.mimeType,
          timestamp,
        };
      }
      const preview: DriveFilePreview = {
        fileId: resource.id,
        name: resource.name,
        mimeType: resource.mimeType,
        kind: previewKind,
        truncated: fetched.truncated,
        byteSize: fetched.byteSize,
        text: fetched.text,
      };
      const entry = this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.preview",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: resource.mimeType,
          kind: previewKind,
          via: fetched.via,
          truncated: fetched.truncated,
          byteSize: fetched.byteSize,
          previewLength: preview.text.length,
          // Body bytes are never written to the audit log.
        },
      });
      return {
        state: "connected",
        preview,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_DRIVE,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.drive.file.preview", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.preview",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_DRIVE, error: errorSummary(err) },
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
   * Drive content streaming (ADR-0012). Returns the bytes for a single
   * file. The route layer wraps this in HTTP headers (defanged
   * Content-Type via `pickServeMime`, `Content-Disposition`,
   * `X-Content-Type-Options: nosniff`).
   *
   * Discipline:
   *   - MIME and filename are re-read from Drive; never trusted from
   *     query / header / URL parameters.
   *   - Files larger than `DRIVE_CONTENT_CAP_BYTES` are refused.
   *   - On Google-app types the response is a PDF export, not the
   *     native format.
   *   - Audit-log records filename + size + mimeType, never bytes.
   */
  async driveFileContent(id: string): Promise<
    | {
        kind: "ok";
        filename: string;
        mimeType: string;
        byteSize: number;
        bytes: Buffer;
        via: "alt-media" | "export-pdf";
        auditId: string;
      }
    | { kind: "not-connected"; reason: string }
    | { kind: "not-found"; reason: string }
    | { kind: "unsupported"; reason: string; mimeType: string }
    | { kind: "too-large"; reason: string; size: number; cap: number }
  > {
    this.allow("google.drive.file.content.stream");
    await this.ensureBootstrapped();
    const safeId = id.trim();
    if (!safeId) {
      return { kind: "not-found", reason: "File id is required." };
    }
    if (!this.oauth) {
      return {
        kind: "not-connected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
      };
    }
    const access = await this.getAllowedAccessToken("google.drive.file.content.stream");
    if (access.state !== "ok") {
      return { kind: "not-connected", reason: access.reason };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        kind: "not-connected",
        reason: "The stored token does not include the Drive scope.",
      };
    }

    // Step 1: server-trusted metadata read. Filename + MIME come
    // from Drive, never from the request.
    let resource;
    try {
      resource = await this.drive.getFile(tokens.accessToken, safeId);
    } catch (err) {
      const handled = await this.handleAuthFailure(
        "google.drive.file.content.stream",
        err,
      );
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          stage: "metadata",
          error: errorSummary(err),
        },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
    if (!resource) {
      return { kind: "not-found", reason: `Drive file "${safeId}" was not found.` };
    }

    if (!isContentStreamSupported(resource.mimeType)) {
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "denied",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: resource.mimeType,
          reason: "unsupported-mime-type",
        },
      });
      return {
        kind: "unsupported",
        reason:
          "Inline preview is not available for this file type. " +
          "Open the file in Drive instead.",
        mimeType: resource.mimeType,
      };
    }

    if (
      typeof resource.size === "number" &&
      resource.size > DRIVE_CONTENT_CAP_BYTES
    ) {
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "denied",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: resource.mimeType,
          size: resource.size,
          cap: DRIVE_CONTENT_CAP_BYTES,
          reason: "exceeds-content-cap",
        },
      });
      return {
        kind: "too-large",
        reason:
          `File is ${resource.size} bytes; the preview cap is ${DRIVE_CONTENT_CAP_BYTES}.`,
        size: resource.size,
        cap: DRIVE_CONTENT_CAP_BYTES,
      };
    }

    // Step 2: stream the bytes.
    try {
      const fetched = await this.drive.fetchContentBytes(
        tokens.accessToken,
        safeId,
        { mimeType: resource.mimeType, maxBytes: DRIVE_CONTENT_CAP_BYTES },
      );
      if (!fetched) {
        return {
          kind: "not-found",
          reason: `Drive content for "${safeId}" was not found.`,
        };
      }
      const entry = this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          filename: resource.name,
          mimeType: resource.mimeType,
          servedMimeType: fetched.servedMimeType,
          byteSize: fetched.byteSize,
          via: fetched.via,
        },
      });
      return {
        kind: "ok",
        filename: resource.name,
        mimeType: fetched.servedMimeType,
        byteSize: fetched.byteSize,
        bytes: fetched.bytes,
        via: fetched.via,
        auditId: entry.id,
      };
    } catch (err) {
      if (
        err instanceof OAuthUpstreamError &&
        err.status === 413
      ) {
        this.audit.append({
          actor: "backend.services.google.drive",
          actionClass: "google.drive.file.content.stream",
          riskClass: "low",
          reversibility: "reversible",
          target: `google:drive:file:${safeId}`,
          outcome: "denied",
          detail: {
            scope: GOOGLE_SCOPE_DRIVE,
            fileId: safeId,
            mimeType: resource.mimeType,
            cap: DRIVE_CONTENT_CAP_BYTES,
            reason: "exceeds-content-cap-late",
          },
        });
        return {
          kind: "too-large",
          reason: "File exceeds the preview cap.",
          size: -1,
          cap: DRIVE_CONTENT_CAP_BYTES,
        };
      }
      const handled = await this.handleAuthFailure(
        "google.drive.file.content.stream",
        err,
      );
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          stage: "bytes",
          error: errorSummary(err),
        },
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

  async driveFileDetail(id: string): Promise<DriveFileDetailResponse> {
    this.allow("google.drive.file.read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "File id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.drive.file.read");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason: "The stored token does not include the Drive scope.",
        timestamp,
      };
    }
    try {
      const resource = await this.drive.getFile(tokens.accessToken, safeId);
      if (!resource) {
        return {
          state: "not-found",
          reason: `Drive file "${safeId}" was not found.`,
          timestamp,
        };
      }
      const detail: DriveFileDetail = {
        id: resource.id,
        name: resource.name,
        mimeType: resource.mimeType,
        size: resource.size,
        modifiedAt: resource.modifiedAt,
        webViewLink: resource.webViewLink,
        parents: resource.parents,
        trashed: resource.trashed,
      };
      const entry = this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: detail.mimeType,
        },
      });
      return {
        state: "connected",
        file: detail,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_DRIVE,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.drive.file.read", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_DRIVE, error: errorSummary(err) },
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

  // ---- Internals -------------------------------------------------------


}
