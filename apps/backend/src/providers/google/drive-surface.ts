import type { DriveFileSnippet } from "@labz/contracts";

import { OAuthUpstreamError } from "./oauth-client.js";
import {
  DRIVE_BASE,
  DRIVE_UPLOAD_BASE,
  type SurfaceClientDeps,
  authHeaders,
  clampLimit,
  getJson,
  sendJson,
} from "./_http.js";

/**
 * Drive surface client. See providers/google/surfaces.ts for the
 * ADR-0004 / ADR-0009 preamble. This file owns DriveClient, the
 * Drive-specific input / output shapes, and the (Drive-only) multipart
 * body builder.
 */

interface DriveListResponse {
  files?: Array<{
    id: string;
    name?: string;
    mimeType?: string;
    parents?: string[];
    modifiedTime?: string;
    webViewLink?: string;
  }>;
  nextPageToken?: string;
}

export interface DriveFileResource {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  /** Bytes when known. */
  size: number | null;
  modifiedAt: string | null;
  webViewLink: string | null;
  md5Checksum: string | null;
  trashed: boolean;
}

export interface DriveMemoryEntry {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  modifiedAt: string;
  webViewLink: string | null;
  isFolder: boolean;
}

interface DriveApiFile {
  id?: string;
  name?: string;
  mimeType?: string;
  parents?: string[];
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  md5Checksum?: string;
  trashed?: boolean;
}

function toDriveResource(f: DriveApiFile): DriveFileResource {
  return {
    id: f.id ?? "",
    name: f.name ?? "",
    mimeType: f.mimeType ?? "application/octet-stream",
    parents: f.parents ?? [],
    size: f.size !== undefined ? Number(f.size) : null,
    modifiedAt: f.modifiedTime ?? null,
    webViewLink: f.webViewLink ?? null,
    md5Checksum: f.md5Checksum ?? null,
    trashed: Boolean(f.trashed),
  };
}

const DRIVE_FILE_FIELDS =
  "id,name,mimeType,parents,size,modifiedTime,webViewLink,md5Checksum,trashed";

export interface DriveCreateFileInput {
  name: string;
  mimeType: string;
  parents?: string[];
  /** UTF-8 text content. Use `bytes` for binary uploads. */
  text?: string;
  /** Raw bytes (e.g. PDF, DOCX). */
  bytes?: Uint8Array;
}

export interface DrivePermissionInput {
  /** `user` | `group` | `domain` | `anyone`. */
  type: "user" | "group" | "domain" | "anyone";
  /** `owner` | `organizer` | `fileOrganizer` | `writer` | `commenter` | `reader`. */
  role: "owner" | "organizer" | "fileOrganizer" | "writer" | "commenter" | "reader";
  /** Email address for user/group, domain string for domain. Omitted for `anyone`. */
  emailAddress?: string;
  domain?: string;
  /** Whether anyone-with-the-link can find it via discovery. */
  allowFileDiscovery?: boolean;
  /** Whether to send a Google notification email. */
  sendNotificationEmail?: boolean;
}

export interface DrivePermissionRecord {
  id: string;
  type: string;
  role: string;
  emailAddress: string | null;
  domain: string | null;
  allowFileDiscovery: boolean | null;
  deleted: boolean;
}

export interface DrivePermissionList {
  permissions: DrivePermissionRecord[];
}

interface DriveApiPermission {
  id?: string;
  type?: string;
  role?: string;
  emailAddress?: string;
  domain?: string;
  allowFileDiscovery?: boolean;
  deleted?: boolean;
}

function toDrivePermissionRecord(p: DriveApiPermission): DrivePermissionRecord {
  return {
    id: p.id ?? "",
    type: p.type ?? "",
    role: p.role ?? "",
    emailAddress: p.emailAddress ?? null,
    domain: p.domain ?? null,
    allowFileDiscovery:
      typeof p.allowFileDiscovery === "boolean" ? p.allowFileDiscovery : null,
    deleted: Boolean(p.deleted),
  };
}

/**
 * Drive MIME types that round-trip cleanly to plain text via the
 * `?alt=media` content endpoint. Conservative on purpose — anything
 * not in the list returns null from `fetchTextPreview` and the route
 * falls back to a metadata-only response.
 */
const TEXT_LIKE_EXACT = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "text/x-markdown",
  "text/x-log",
  "application/json",
  "application/x-yaml",
  "application/x-ndjson",
]);

const TEXT_LIKE_PREFIXES = ["text/"];

export function isTextLikeMimeType(mime: string): boolean {
  if (!mime) return false;
  if (TEXT_LIKE_EXACT.has(mime)) return true;
  return TEXT_LIKE_PREFIXES.some((p) => mime.startsWith(p));
}

/**
 * Map a Google MIME type to the export target we want when reading a
 * preview. Returns `null` for non-Google MIME types — those go through
 * `alt=media` if they are text-like.
 */
export function pickExportMimeType(mime: string): string | null {
  switch (mime) {
    case "application/vnd.google-apps.document":
      return "text/plain";
    case "application/vnd.google-apps.spreadsheet":
      return "text/csv";
    case "application/vnd.google-apps.presentation":
      return "text/plain";
    default:
      return null;
  }
}

/**
 * Drive Google-app MIME types that get exported to PDF for inline
 * preview (ADR-0012). Non-Google MIMEs return null — the caller
 * streams the bytes verbatim via `?alt=media`.
 */
export function pickContentExportMimeType(mime: string): string | null {
  switch (mime) {
    case "application/vnd.google-apps.document":
    case "application/vnd.google-apps.spreadsheet":
    case "application/vnd.google-apps.presentation":
    case "application/vnd.google-apps.drawing":
      return "application/pdf";
    default:
      return null;
  }
}

/**
 * MIME types ADR-0012 authorises for inline content streaming. Used
 * by the service layer to short-circuit known-unsupported types
 * before doing a network round-trip. Anything outside this set falls
 * back to a metadata-only response with a deep link to Drive.
 */
const CONTENT_STREAM_SUPPORTED = new Set<string>([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  // Google-app types are handled separately via pickContentExportMimeType.
]);

export function isContentStreamSupported(mime: string): boolean {
  if (!mime) return false;
  if (pickContentExportMimeType(mime)) return true;
  return CONTENT_STREAM_SUPPORTED.has(mime);
}

/** Build a multipart/related body for a Drive metadata + content upload. */
function buildMultipartBody(
  metadata: Record<string, unknown>,
  content: Buffer,
  contentMimeType: string,
): { body: Buffer; boundary: string } {
  const boundary = `labz-drive-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const metaPart = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    "utf8",
  );
  const contentHeader = Buffer.from(
    `--${boundary}\r\nContent-Type: ${contentMimeType}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    body: Buffer.concat([metaPart, contentHeader, content, tail]),
    boundary,
  };
}

export class DriveClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async listRecent(
    accessToken: string,
    limit?: number,
  ): Promise<{ items: DriveFileSnippet[] }> {
    const n = clampLimit(limit);
    const params = new URLSearchParams({
      pageSize: String(n),
      orderBy: "modifiedTime desc",
      fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
      // Exclude Trash explicitly.
      q: "trashed = false",
    });
    const data = await getJson<DriveListResponse>(
      `${DRIVE_BASE}/files?${params.toString()}`,
      accessToken,
      this.fetchImpl,
    );
    const items = (data.files ?? []).map<DriveFileSnippet>((f) => ({
      id: f.id,
      name: f.name ?? "(unnamed file)",
      mimeType: f.mimeType ?? "application/octet-stream",
      modifiedAt: f.modifiedTime ?? new Date(0).toISOString(),
      webViewLink: f.webViewLink ?? null,
    }));
    return { items };
  }

  /**
   * List files inside a specific Drive folder (ADR-0021 memory sync).
   * Uses the standard `'parentId' in parents` filter. Folders are
   * filtered out from the result so callers see leaf documents only.
   */
  async listFolderFiles(
    accessToken: string,
    folderId: string,
    limit?: number,
  ): Promise<{ items: DriveFileSnippet[] }> {
    const n = clampLimit(limit, 100);
    const safeId = folderId.replace(/'/g, "\\'");
    const q = `'${safeId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;
    const params = new URLSearchParams({
      pageSize: String(n),
      orderBy: "modifiedTime desc",
      fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
      q,
    });
    const data = await getJson<DriveListResponse>(
      `${DRIVE_BASE}/files?${params.toString()}`,
      accessToken,
      this.fetchImpl,
    );
    const items = (data.files ?? []).map<DriveFileSnippet>((f) => ({
      id: f.id,
      name: f.name ?? "(unnamed file)",
      mimeType: f.mimeType ?? "application/octet-stream",
      modifiedAt: f.modifiedTime ?? new Date(0).toISOString(),
      webViewLink: f.webViewLink ?? null,
    }));
    return { items };
  }

  /** Full non-folder Drive file listing. */
  async listAllFiles(accessToken: string): Promise<{ items: DriveFileSnippet[] }> {
    const out: DriveFileSnippet[] = [];
    let pageToken: string | null = null;
    do {
      const params = new URLSearchParams({
        pageSize: "1000",
        orderBy: "modifiedTime desc",
        fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)",
        q: "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const data = await getJson<DriveListResponse>(
        `${DRIVE_BASE}/files?${params.toString()}`,
        accessToken,
        this.fetchImpl,
      );
      out.push(
        ...(data.files ?? []).map<DriveFileSnippet>((f) => ({
          id: f.id,
          name: f.name ?? "(unnamed file)",
          mimeType: f.mimeType ?? "application/octet-stream",
          modifiedAt: f.modifiedTime ?? new Date(0).toISOString(),
          webViewLink: f.webViewLink ?? null,
        })),
      );
      pageToken = data.nextPageToken ?? null;
    } while (pageToken);
    return { items: out };
  }

  /**
   * Memory-prioritization listing. Includes folders and parent ids so
   * the service layer can resolve the small set of authorized Drive
   * paths without indexing the entire corpus.
   */
  async listAllEntriesForMemory(accessToken: string): Promise<{ items: DriveMemoryEntry[] }> {
    const out: DriveMemoryEntry[] = [];
    let pageToken: string | null = null;
    do {
      const params = new URLSearchParams({
        pageSize: "1000",
        orderBy: "modifiedTime desc",
        fields: "nextPageToken,files(id,name,mimeType,parents,modifiedTime,webViewLink)",
        q: "trashed = false",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const data = await getJson<DriveListResponse>(
        `${DRIVE_BASE}/files?${params.toString()}`,
        accessToken,
        this.fetchImpl,
      );
      out.push(
        ...(data.files ?? []).map<DriveMemoryEntry>((f) => ({
          id: f.id,
          name: f.name ?? "(unnamed file)",
          mimeType: f.mimeType ?? "application/octet-stream",
          parents: f.parents ?? [],
          modifiedAt: f.modifiedTime ?? new Date(0).toISOString(),
          webViewLink: f.webViewLink ?? null,
          isFolder: f.mimeType === "application/vnd.google-apps.folder",
        })),
      );
      pageToken = data.nextPageToken ?? null;
    } while (pageToken);
    return { items: out };
  }

  /** Read a single file's metadata, including parents and size. */
  async getFile(
    accessToken: string,
    fileId: string,
  ): Promise<DriveFileResource | null> {
    try {
      const f = await getJson<DriveApiFile>(
        `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}`,
        accessToken,
        this.fetchImpl,
      );
      return toDriveResource(f);
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * Create a new file. Two paths:
   *  - metadata-only (Google Docs / Sheets shells): no `text`/`bytes`.
   *  - metadata + content (multipart upload).
   */
  async createFile(
    accessToken: string,
    input: DriveCreateFileInput,
  ): Promise<DriveFileResource> {
    const metadata: Record<string, unknown> = {
      name: input.name,
      mimeType: input.mimeType,
    };
    if (input.parents && input.parents.length > 0) metadata.parents = input.parents;

    if (!input.text && !input.bytes) {
      const body = await sendJson<Record<string, unknown>, DriveApiFile>(
        `${DRIVE_BASE}/files?fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}`,
        "POST",
        accessToken,
        metadata,
        this.fetchImpl,
      );
      return toDriveResource(body ?? {});
    }

    const buf =
      input.bytes !== undefined
        ? Buffer.from(input.bytes)
        : Buffer.from(input.text ?? "", "utf8");
    const { body, boundary } = buildMultipartBody(metadata, buf, input.mimeType);
    const res = await this.fetchImpl(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}`,
      {
        method: "POST",
        headers: {
          ...authHeaders(accessToken),
          "Content-Type": `multipart/related; boundary=${boundary}`,
          "Content-Length": String(body.byteLength),
        },
        body,
      },
    );
    if (!res.ok) {
      throw new OAuthUpstreamError(res.status, null, `Drive create ${res.status}`);
    }
    const json = (await res.json()) as DriveApiFile;
    return toDriveResource(json);
  }

  /**
   * Replace file content with new bytes / text. The mime type stays
   * the same (use a separate rename/move if needed).
   */
  async updateFileContent(
    accessToken: string,
    fileId: string,
    args: { mimeType: string; text?: string; bytes?: Uint8Array },
  ): Promise<DriveFileResource> {
    const buf =
      args.bytes !== undefined
        ? Buffer.from(args.bytes)
        : Buffer.from(args.text ?? "", "utf8");
    const res = await this.fetchImpl(
      `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}`,
      {
        method: "PATCH",
        headers: {
          ...authHeaders(accessToken),
          "Content-Type": args.mimeType,
          "Content-Length": String(buf.byteLength),
        },
        body: buf,
      },
    );
    if (!res.ok) {
      throw new OAuthUpstreamError(res.status, null, `Drive update ${res.status}`);
    }
    const json = (await res.json()) as DriveApiFile;
    return toDriveResource(json);
  }

  async renameFile(
    accessToken: string,
    fileId: string,
    newName: string,
  ): Promise<DriveFileResource> {
    const body = await sendJson<{ name: string }, DriveApiFile>(
      `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}`,
      "PATCH",
      accessToken,
      { name: newName },
      this.fetchImpl,
    );
    return toDriveResource(body ?? {});
  }

  async moveFile(
    accessToken: string,
    fileId: string,
    args: { addParents: string[]; removeParents: string[] },
  ): Promise<DriveFileResource> {
    const params = new URLSearchParams({
      addParents: args.addParents.join(","),
      removeParents: args.removeParents.join(","),
      fields: DRIVE_FILE_FIELDS,
    });
    const body = await sendJson<Record<string, never>, DriveApiFile>(
      `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      "PATCH",
      accessToken,
      {},
      this.fetchImpl,
    );
    return toDriveResource(body ?? {});
  }

  /**
   * Trash route: PATCH with `{ trashed: true }`. ADR-0009 §2 records
   * the Drive-trash semantics: "Drive trash is not a durable recovery
   * surface". The route layer surfaces that to the operator at the
   * approval card.
   */
  async deleteFile(
    accessToken: string,
    fileId: string,
  ): Promise<DriveFileResource> {
    const body = await sendJson<{ trashed: boolean }, DriveApiFile>(
      `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}`,
      "PATCH",
      accessToken,
      { trashed: true },
      this.fetchImpl,
    );
    return toDriveResource(body ?? {});
  }

  /**
   * Fetch a size-capped plain-text preview for a Drive file.
   * Supports two paths:
   *   - `alt=media` for text-like MIMEs (text/plain, text/markdown,
   *     source files, JSON/YAML/CSV).
   *   - Google's `export?mimeType=text/plain` for Google Docs, and
   *     `text/csv` for Google Sheets.
   *
   * Caller passes the cap in bytes; we read up to that many bytes,
   * decode as UTF-8 (best-effort), and report whether the source was
   * larger. Failure modes propagate as `OAuthUpstreamError` like the
   * other surface calls. Returns `null` for unsupported MIME types
   * the route layer should refuse.
   */
  async fetchTextPreview(
    accessToken: string,
    fileId: string,
    args: { mimeType: string; capBytes: number },
  ): Promise<
    | { text: string; truncated: boolean; byteSize: number; via: "media" | "export"; sourceMimeType: string }
    | null
  > {
    const exportTarget = pickExportMimeType(args.mimeType);
    if (!exportTarget && !isTextLikeMimeType(args.mimeType)) {
      return null;
    }
    const url = exportTarget
      ? `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportTarget)}`
      : `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
    const res = await this.fetchImpl(url, { headers: authHeaders(accessToken) });
    if (!res.ok) {
      let code: string | null = null;
      try {
        const body = (await res.json()) as { error?: { status?: string } };
        code = body?.error?.status ?? null;
      } catch {
        // ignore
      }
      throw new OAuthUpstreamError(res.status, code, `Drive preview ${res.status}`);
    }
    // Read up to capBytes + a small lookahead so we can tell whether
    // the source was truncated.
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const truncated = bytes.byteLength > args.capBytes;
    const slice = truncated ? bytes.subarray(0, args.capBytes) : bytes;
    const text = Buffer.from(slice).toString("utf8");
    return {
      text,
      truncated,
      byteSize: bytes.byteLength,
      via: exportTarget ? "export" : "media",
      sourceMimeType: exportTarget ?? args.mimeType,
    };
  }

  /**
   * Fetch the raw bytes of a Drive file for inline-preview streaming
   * (ADR-0012). For non-Google MIMEs the bytes come straight from
   * `?alt=media`. For `application/vnd.google-apps.{document,
   * spreadsheet,presentation}` the file is exported to PDF first.
   *
   * `maxBytes` is a hard refusal threshold: if the upstream
   * `Content-Length` header (or accumulated read size) exceeds the
   * cap, the call rejects with a 413-style `OAuthUpstreamError` so
   * the route can convert it to a typed 413 envelope. The caller
   * pre-checks `DriveFileResource.size` from `getFile()` for an
   * up-front refusal — this is a defence-in-depth backstop.
   */
  async fetchContentBytes(
    accessToken: string,
    fileId: string,
    args: { mimeType: string; maxBytes: number },
  ): Promise<
    | {
        bytes: Buffer;
        byteSize: number;
        servedMimeType: string;
        via: "alt-media" | "export-pdf";
      }
    | null
  > {
    const exportTarget = pickContentExportMimeType(args.mimeType);
    const url = exportTarget
      ? `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportTarget)}`
      : `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
    const res = await this.fetchImpl(url, { headers: authHeaders(accessToken) });
    if (res.status === 404) return null;
    if (!res.ok) {
      let code: string | null = null;
      try {
        const body = (await res.json()) as { error?: { status?: string } };
        code = body?.error?.status ?? null;
      } catch {
        // ignore
      }
      throw new OAuthUpstreamError(res.status, code, `Drive content ${res.status}`);
    }
    // Up-front size check via Content-Length when present. The hard
    // body-side check below is the source of truth — Content-Length
    // is advisory.
    const cl = res.headers.get("content-length");
    if (cl && Number.isFinite(Number(cl)) && Number(cl) > args.maxBytes) {
      throw new OAuthUpstreamError(
        413,
        "content_too_large",
        `Drive file exceeds the ${args.maxBytes}-byte preview cap`,
      );
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > args.maxBytes) {
      throw new OAuthUpstreamError(
        413,
        "content_too_large",
        `Drive file exceeds the ${args.maxBytes}-byte preview cap`,
      );
    }
    return {
      bytes: buf,
      byteSize: buf.byteLength,
      servedMimeType: exportTarget ?? args.mimeType,
      via: exportTarget ? "export-pdf" : "alt-media",
    };
  }

  async listPermissions(
    accessToken: string,
    fileId: string,
  ): Promise<DrivePermissionList> {
    const body = await getJson<{ permissions?: DriveApiPermission[] }>(
      `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,type,role,emailAddress,domain,allowFileDiscovery,deleted)`,
      accessToken,
      this.fetchImpl,
    );
    return {
      permissions: (body.permissions ?? []).map(toDrivePermissionRecord),
    };
  }

  /**
   * Apply an ACL diff: adds (create) plus removes (delete by
   * permission id) plus role-changes (PATCH role). Link-share is
   * modelled as an `anyone` permission. Returns the full new
   * permission list so the service can compute the post-diff hash.
   */
  async modifyPermissions(
    accessToken: string,
    fileId: string,
    args: {
      add: DrivePermissionInput[];
      remove: string[]; // permission ids
      updateRoles: Array<{ permissionId: string; role: DrivePermissionInput["role"] }>;
      sendNotificationEmail?: boolean;
    },
  ): Promise<DrivePermissionList> {
    for (const p of args.add) {
      const params = new URLSearchParams({
        fields: "id,type,role,emailAddress,domain,allowFileDiscovery,deleted",
        sendNotificationEmail: String(Boolean(p.sendNotificationEmail ?? args.sendNotificationEmail ?? false)),
      });
      await sendJson<DrivePermissionInput, DriveApiPermission>(
        `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/permissions?${params.toString()}`,
        "POST",
        accessToken,
        {
          type: p.type,
          role: p.role,
          emailAddress: p.emailAddress,
          domain: p.domain,
          allowFileDiscovery: p.allowFileDiscovery,
        },
        this.fetchImpl,
      );
    }
    for (const update of args.updateRoles) {
      await sendJson<{ role: string }, DriveApiPermission>(
        `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(update.permissionId)}?fields=id,type,role`,
        "PATCH",
        accessToken,
        { role: update.role },
        this.fetchImpl,
      );
    }
    for (const id of args.remove) {
      await sendJson<undefined, void>(
        `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(id)}`,
        "DELETE",
        accessToken,
        undefined,
        this.fetchImpl,
      );
    }
    return this.listPermissions(accessToken, fileId);
  }
}
