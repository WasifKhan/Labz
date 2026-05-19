import type {
  DriveFileDetail,
  DriveFileDetailResponse,
  DriveFilePreview,
  DriveFilePreviewResponse,
} from "@labz/contracts";

import { UpstreamError } from "../../../errors.js";
import {
  GOOGLE_SCOPE_DRIVE,
  OAuthUpstreamError,
  hasDriveReadAccess,
} from "../../../providers/google/index.js";
import { isContentStreamSupported } from "../../../providers/google/surfaces.js";

import type { GoogleCalendarReadService } from "../calendar-read.js";
import {
  DRIVE_CONTENT_CAP_BYTES,
  DRIVE_PREVIEW_CAP_BYTES,
  errorSummary,
  pickPreviewKind,
} from "../identity.js";

/**
 * Drive-read content / preview / detail / streaming methods.
 * Extracted from `drive-read.ts` per the locked decomposition plan.
 *
 * Each call site preserves its audit / authorize / scope-check
 * sequence byte-for-byte; only the encapsulation changes (free
 * functions taking the shell-class `self` rather than methods on
 * the class itself).
 */

export async function fetchDriveTextForMemory(
  self: GoogleCalendarReadService,
  fileId: string,
  mimeType: string,
  capBytes: number,
): Promise<{ text: string; truncated: boolean; byteSize: number } | null> {
  if (!self.oauth) return null;
  const access = await self.getAllowedAccessToken("google.drive.file.preview");
  if (access.state !== "ok") return null;
  const tokens = access.tokens;
  const scopes = tokens.scope.split(/\s+/).filter(Boolean);
  if (!hasDriveReadAccess(scopes)) return null;
  const fetched = await self.drive.fetchTextPreview(tokens.accessToken, fileId, {
    mimeType,
    capBytes,
  });
  if (!fetched) return null;
  self.audit.append({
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

export async function driveFilePreview(
  self: GoogleCalendarReadService,
  id: string,
): Promise<DriveFilePreviewResponse> {
  self.allow("google.drive.file.preview");
  await self.ensureBootstrapped();
  const timestamp = new Date().toISOString();
  const safeId = id.trim();
  if (!safeId) {
    return { state: "not-found", reason: "File id is required.", timestamp };
  }
  if (!self.oauth) {
    return {
      state: "disconnected",
      reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
      timestamp,
    };
  }
  const access = await self.getAllowedAccessToken("google.drive.file.preview");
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
    const resource = await self.drive.getFile(tokens.accessToken, safeId);
    if (!resource) {
      return {
        state: "not-found",
        reason: `Drive file "${safeId}" was not found.`,
        timestamp,
      };
    }
    const previewKind = pickPreviewKind(resource.mimeType);
    if (previewKind === "unsupported") {
      self.audit.append({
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
    const fetched = await self.drive.fetchTextPreview(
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
    const entry = self.audit.append({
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
    const handled = await self.handleAuthFailure("google.drive.file.preview", err);
    if (handled.disconnected) {
      return { state: "disconnected", reason: handled.reason, timestamp };
    }
    self.audit.append({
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

export async function driveFileContent(
  self: GoogleCalendarReadService,
  id: string,
): Promise<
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
  self.allow("google.drive.file.content.stream");
  await self.ensureBootstrapped();
  const safeId = id.trim();
  if (!safeId) {
    return { kind: "not-found", reason: "File id is required." };
  }
  if (!self.oauth) {
    return {
      kind: "not-connected",
      reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
    };
  }
  const access = await self.getAllowedAccessToken("google.drive.file.content.stream");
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
    resource = await self.drive.getFile(tokens.accessToken, safeId);
  } catch (err) {
    const handled = await self.handleAuthFailure(
      "google.drive.file.content.stream",
      err,
    );
    if (handled.disconnected) {
      return { kind: "not-connected", reason: handled.reason };
    }
    self.audit.append({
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
    self.audit.append({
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
    self.audit.append({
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
    const fetched = await self.drive.fetchContentBytes(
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
    const entry = self.audit.append({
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
      self.audit.append({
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
    const handled = await self.handleAuthFailure(
      "google.drive.file.content.stream",
      err,
    );
    if (handled.disconnected) {
      return { kind: "not-connected", reason: handled.reason };
    }
    self.audit.append({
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

export async function driveFileDetail(
  self: GoogleCalendarReadService,
  id: string,
): Promise<DriveFileDetailResponse> {
  self.allow("google.drive.file.read");
  await self.ensureBootstrapped();
  const timestamp = new Date().toISOString();
  const safeId = id.trim();
  if (!safeId) {
    return { state: "not-found", reason: "File id is required.", timestamp };
  }
  if (!self.oauth) {
    return {
      state: "disconnected",
      reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
      timestamp,
    };
  }
  const access = await self.getAllowedAccessToken("google.drive.file.read");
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
    const resource = await self.drive.getFile(tokens.accessToken, safeId);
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
    const entry = self.audit.append({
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
    const handled = await self.handleAuthFailure("google.drive.file.read", err);
    if (handled.disconnected) {
      return { state: "disconnected", reason: handled.reason, timestamp };
    }
    self.audit.append({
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
