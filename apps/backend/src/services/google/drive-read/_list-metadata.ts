import type { DriveSnippetsResponse } from "@labz/contracts";

import {
  GOOGLE_SCOPE_DRIVE,
  hasDriveReadAccess,
} from "../../../providers/google/index.js";

import type { GoogleCalendarReadService } from "../calendar-read.js";

/**
 * Drive-read list / metadata methods (snippet list, folder/all listings
 * for memory sync, resume-candidate detection). Extracted from
 * `drive-read.ts` per the locked decomposition plan.
 *
 * Each call site preserves its audit / authorize / scope-check
 * sequence byte-for-byte; the only structural change is delegating
 * to the shell class's widened-public members rather than calling
 * via `this.<protected>` from inside the class.
 */

export async function findResumeCandidates(
  self: GoogleCalendarReadService,
  hint: string,
  limit = 5,
): Promise<{
  items: { id: string; name: string; mimeType: string; webViewLink: string | null; modifiedAt: string }[];
  note: string;
  attempted: boolean;
}> {
  if (!self.oauth) {
    return { items: [], note: "Google OAuth not configured.", attempted: false };
  }
  const access = await self.getAllowedAccessToken("google.drive.snippet.read").catch(() => null);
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
    const { items } = await self.drive.listRecent(tokens.accessToken, 20);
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
    self.audit.append({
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

export async function listFolderFilesForMemory(
  self: GoogleCalendarReadService,
  folderId: string,
  limit: number,
): Promise<
  | { state: "ok"; items: Array<{ id: string; name: string; mimeType: string; modifiedAt: string }> }
  | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
> {
  if (!self.oauth) {
    return { state: "not-configured", reason: "Google OAuth not configured." };
  }
  const access = await self.getAllowedAccessToken("google.drive.snippet.read");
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
  const { items } = await self.drive.listFolderFiles(
    tokens.accessToken,
    folderId,
    limit,
  );
  self.audit.append({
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

export async function listAllDriveFilesForMemory(
  self: GoogleCalendarReadService,
): Promise<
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
  if (!self.oauth) {
    return { state: "not-configured", reason: "Google OAuth not configured." };
  }
  const access = await self.getAllowedAccessToken("google.drive.snippet.read");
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
  const { items } = await self.drive.listAllEntriesForMemory(tokens.accessToken);
  self.audit.append({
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

export async function driveRecent(
  self: GoogleCalendarReadService,
  limit?: number,
): Promise<DriveSnippetsResponse> {
  return self.runSnippet({
    actionClass: "google.drive.snippet.read",
    // ADR-0009 §1: full drive subsumes drive.metadata.readonly.
    scope: GOOGLE_SCOPE_DRIVE,
    scopeCheck: hasDriveReadAccess,
    target: "google:drive:user",
    queryShape: { orderBy: "modifiedTime desc", pageSize: limit ?? 5 },
    fetch: async (accessToken) => {
      const { items } = await self.drive.listRecent(accessToken, limit);
      return { items };
    },
  });
}
