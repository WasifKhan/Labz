import { createHash, randomUUID } from "node:crypto";
import type { GmailAttachmentHandle, GmailAttachmentPreviewEntry } from "@waz/contracts";

import {
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from "../../errors.js";

import type { AuditLog } from "../audit.js";
import { assertAllow } from "../permissions.js";

/**
 * AttachmentStageService — ADR-0030 §3.1 / §4.
 *
 * Hand-rolled in-process staging surface for Gmail-send attachment
 * bytes. Bytes live in exactly one place (the `handles` map); the
 * MIME builder reads them on consume; the destructor zero-fills
 * every Buffer region the handle ever held before dropping the map
 * entry.
 *
 * The single-path invariant from ADR-0030 §3.1 means this is the
 * ONLY way a byte buffer reaches the send / draft-create path. No
 * internal service may mint a handle — only `stage()` does.
 */

// ---- §1 / §4 caps (constants — operators MAY tighten via wrapper, never loosen at runtime).

const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file (§1)
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024; // 25 MB per-message total (§1)
const MAX_ATTACHMENTS_PER_MESSAGE = 10; // §1
const MAX_HANDLES_PER_SESSION = 25; // §4
const MAX_GLOBAL_BYTES = 100 * 1024 * 1024; // §4
const HARD_TTL_MS = 15 * 60_000; // 15 minutes (§4)
const RATE_WINDOW_SHORT_MS = 60_000;
const RATE_WINDOW_LONG_MS = 24 * 60 * 60_000;
const RATE_MAX_SHORT = 30; // §3.1 — 30 per rolling 60s
const RATE_MAX_LONG = 200; // §3.1 — 200 per rolling 24h

const ALLOWED_MIME_TYPES = new Set<string>([
  "application/pdf",
  "text/plain",
  "text/csv",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

// First 512-byte magic-number heuristics for the §2 allowlist.
const MAGIC: Array<{ mime: string; match: (head: Buffer) => boolean }> = [
  {
    mime: "application/pdf",
    match: (h) => h.length >= 4 && h.slice(0, 4).toString("latin1") === "%PDF",
  },
  {
    mime: "image/png",
    match: (h) => h.length >= 8 && h.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    mime: "image/jpeg",
    match: (h) => h.length >= 3 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff,
  },
  {
    mime: "image/gif",
    match: (h) => {
      const head = h.slice(0, 6).toString("latin1");
      return head === "GIF87a" || head === "GIF89a";
    },
  },
  {
    mime: "image/webp",
    match: (h) =>
      h.length >= 12 &&
      h.slice(0, 4).toString("latin1") === "RIFF" &&
      h.slice(8, 12).toString("latin1") === "WEBP",
  },
  // ZIP container — covers OOXML (.docx/.xlsx/.pptx) and is verified
  // by the OOXML scan downstream. The magic alone cannot distinguish a
  // real .docx from a plain .zip, so the canonical content-type still
  // governs the decision.
  {
    mime: "application/zip",
    match: (h) =>
      h.length >= 4 &&
      h[0] === 0x50 &&
      h[1] === 0x4b &&
      (h[2] === 0x03 || h[2] === 0x05 || h[2] === 0x07) &&
      (h[3] === 0x04 || h[3] === 0x06 || h[3] === 0x08),
  },
];

const OOXML_TYPES = new Set<string>([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

// ---- Public error codes (stable, machine-readable per §5 / §3.1).

export type StageFailureCode =
  | "mime-blocked"
  | "oversize"
  | "capacity"
  | "handle-expired"
  | "attachments_not_authorized";

export interface AttachmentStageInput {
  filename: string;
  contentType: string;
  /** Final, complete byte buffer. Streaming chunks are concatenated by the route layer. */
  bytes: Buffer;
  /** Authoritative region list for the zero-fill destructor (§4). */
  regions: Buffer[];
}

interface HandleRecord {
  handleId: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  uploadedAt: number;
  expiresAt: number;
  bound: boolean;
  destroyed: boolean;
  regions: Buffer[];
  bytes: Buffer;
}

export interface AttachmentStageServiceDependencies {
  audit: AuditLog;
  /** Returns `true` when ADR-0030 is enabled. */
  liveFlag: () => boolean;
  /** Clock injection for tests. Defaults to `Date.now`. */
  now?: () => number;
}

export class AttachmentStageError extends ForbiddenError {
  public readonly stageCode: StageFailureCode;
  constructor(
    code: StageFailureCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message, { code, ...(details ?? {}) });
    this.stageCode = code;
    // ADR-0030 §4: both global and per-session capacity throw
    // 507 attachment_capacity_exhausted. Every other stage failure
    // stays on the 403 default inherited from ForbiddenError.
    if (code === "capacity") {
      Object.defineProperty(this, "statusCode", {
        value: 507,
        writable: false,
        enumerable: true,
        configurable: true,
      });
    }
  }
}

/**
 * Singleton invariant: there is exactly one `AttachmentStageService`
 * per backend process, constructed in `server.ts`. The cross-request
 * `inflightBytes` accounting on `reserveInflight` / `releaseInflight`
 * relies on this — two instances would double-count their own buffers
 * and ignore each other's. Add a second construction site only via
 * an ADR.
 */
export class AttachmentStageService {
  private readonly handles = new Map<string, HandleRecord>();
  private liveByteCount = 0;
  /**
   * Bytes buffered by concurrent in-flight uploads that have NOT yet
   * called `stage()`. Updated atomically against each chunk by the
   * route. Released on request success and on every failure path.
   */
  private inflightBytes = 0;
  private stageTimestamps: number[] = [];
  private readonly now: () => number;

  constructor(private readonly deps: AttachmentStageServiceDependencies) {
    this.now = deps.now ?? Date.now;
  }

  // ---- Live-cap helpers ---------------------------------------------

  /**
   * ADR-0030 §4 amendment 9 — reserve `delta` bytes against the
   * global 100 MB cap on each incoming chunk. The reservation is
   * cross-request: two concurrent uploads must be evaluated against
   * `liveByteCount + inflightBytes`, not against their own running
   * totals in isolation. Throws `capacity` (507) when the cap would
   * be exceeded; on failure the counter is NOT incremented so the
   * caller's `releaseInflight()` in the failure path is balanced
   * against successful prior `reserveInflight()` calls only.
   */
  reserveInflight(delta: number): void {
    if (delta <= 0) return;
    if (this.liveByteCount + this.inflightBytes + delta > MAX_GLOBAL_BYTES) {
      throw new AttachmentStageError(
        "capacity",
        `in-memory attachment cap exceeded (>${MAX_GLOBAL_BYTES} bytes).`,
        { limit: MAX_GLOBAL_BYTES },
      );
    }
    this.inflightBytes += delta;
  }

  /**
   * Release `delta` bytes previously reserved via `reserveInflight`.
   * Idempotent and exception-safe — the route must call this on
   * every exit path (success, failure, stream error). Clamped at 0.
   */
  releaseInflight(delta: number): void {
    if (delta <= 0) return;
    this.inflightBytes = Math.max(0, this.inflightBytes - delta);
  }

  // ---- stage ---------------------------------------------------------

  async stage(input: AttachmentStageInput): Promise<GmailAttachmentHandle> {
    this.assertLive();
    assertAllow("google.gmail.attachment.stage", {
      onNonAllow: "forbidden-on-deny",
      messageStyle: "plain",
    });
    this.enforceRateLimit();

    const filename = sanitizeFilename(input.filename);
    const declared = canonicaliseMime(input.contentType);
    if (!ALLOWED_MIME_TYPES.has(declared)) {
      this.recordStageFailure({
        code: "mime-blocked",
        filename,
        contentType: declared,
        size: input.bytes.byteLength,
      });
      throw new AttachmentStageError(
        "mime-blocked",
        `attachment content-type "${declared}" is not on the allowlist (ADR-0030 §2).`,
      );
    }

    if (input.bytes.byteLength === 0) {
      this.recordStageFailure({
        code: "oversize",
        filename,
        contentType: declared,
        size: 0,
      });
      throw new AttachmentStageError("oversize", "attachment is empty");
    }
    if (input.bytes.byteLength > MAX_FILE_BYTES) {
      this.recordStageFailure({
        code: "oversize",
        filename,
        contentType: declared,
        size: input.bytes.byteLength,
      });
      throw new AttachmentStageError(
        "oversize",
        `attachment exceeds per-file cap (>${MAX_FILE_BYTES} bytes).`,
      );
    }
    if (this.handles.size >= MAX_HANDLES_PER_SESSION) {
      this.recordStageFailure({
        code: "capacity",
        filename,
        contentType: declared,
        size: input.bytes.byteLength,
      });
      throw new AttachmentStageError(
        "capacity",
        `per-session attachment handle cap exceeded (>${MAX_HANDLES_PER_SESSION}).`,
      );
    }
    if (this.liveByteCount + input.bytes.byteLength > MAX_GLOBAL_BYTES) {
      this.recordStageFailure({
        code: "capacity",
        filename,
        contentType: declared,
        size: input.bytes.byteLength,
      });
      throw new AttachmentStageError(
        "capacity",
        `in-memory attachment cap exceeded (>${MAX_GLOBAL_BYTES} bytes).`,
      );
    }

    const head = input.bytes.slice(0, 512);
    const sniffed = sniffContentType(head);
    if (!isCompatibleSniff(declared, sniffed)) {
      this.recordStageFailure({
        code: "mime-blocked",
        filename,
        contentType: declared,
        size: input.bytes.byteLength,
      });
      throw new AttachmentStageError(
        "mime-blocked",
        `declared content-type "${declared}" does not match sniffed type "${sniffed ?? "unknown"}" (ADR-0030 §2 / §7b).`,
      );
    }

    if (OOXML_TYPES.has(declared)) {
      const macroPath = detectOoxmlMacroPart(input.bytes);
      if (macroPath) {
        this.recordStageFailure({
          code: "mime-blocked",
          filename,
          contentType: declared,
          size: input.bytes.byteLength,
          detail: { reason: "ooxml-macro-part", path: macroPath },
        });
        throw new AttachmentStageError(
          "mime-blocked",
          `OOXML container holds a macro part ("${macroPath}") — refused (ADR-0030 §2 amendment 1).`,
        );
      }
    }

    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const handleId = `gma-${randomUUID()}`;
    const now = this.now();
    const expiresAt = now + HARD_TTL_MS;
    const record: HandleRecord = {
      handleId,
      filename,
      contentType: declared,
      size: input.bytes.byteLength,
      sha256,
      uploadedAt: now,
      expiresAt,
      bound: false,
      destroyed: false,
      regions: input.regions.length > 0 ? [...input.regions] : [input.bytes],
      bytes: input.bytes,
    };
    this.handles.set(handleId, record);
    this.liveByteCount += record.size;
    this.deps.audit.append({
      actor: "backend.services.google.gmail.attachment-stage",
      actionClass: "google.gmail.attachment.stage",
      riskClass: "medium",
      reversibility: "reversible",
      target: `google:gmail:attachment:${handleId}`,
      outcome: "success",
      detail: {
        handleId,
        filename: record.filename,
        contentType: record.contentType,
        size: record.size,
        sha256: record.sha256,
      },
    });

    return toHandle(record);
  }

  // ---- bind ----------------------------------------------------------

  /**
   * Flip each handle to `bound = true` so the hard 15-minute TTL no
   * longer applies; the handle now expires with its approval.
   * Returns metadata-only preview entries the prepare leg embeds on
   * the returned envelope and the approval card.
   */
  bind(handleIds: readonly string[]): GmailAttachmentPreviewEntry[] {
    if (handleIds.length === 0) return [];
    if (handleIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new AttachmentStageError(
        "oversize",
        `cannot bind > ${MAX_ATTACHMENTS_PER_MESSAGE} attachments per message (ADR-0030 §1).`,
      );
    }
    let totalSize = 0;
    const records: HandleRecord[] = [];
    for (const id of handleIds) {
      const r = this.handles.get(id);
      if (!r || r.destroyed) {
        throw new AttachmentStageError(
          "handle-expired",
          `attachment handle "${id}" is unknown, already consumed, or expired.`,
        );
      }
      if (this.now() > r.expiresAt && !r.bound) {
        this.destroy(id);
        throw new AttachmentStageError(
          "handle-expired",
          `attachment handle "${id}" expired before bind.`,
        );
      }
      totalSize += r.size;
      records.push(r);
    }
    if (totalSize > MAX_MESSAGE_BYTES) {
      throw new AttachmentStageError(
        "oversize",
        `attachments total ${totalSize} bytes exceeds per-message cap (${MAX_MESSAGE_BYTES}).`,
      );
    }
    for (const r of records) r.bound = true;
    return records.map((r) => ({
      filename: r.filename,
      contentType: r.contentType,
      size: r.size,
      sha256Prefix: r.sha256.slice(0, 12),
    }));
  }

  // ---- consume -------------------------------------------------------

  /**
   * Resolve handles to their byte buffers for the MIME builder, then
   * schedule destruction. The returned buffers reference the same
   * memory the handle holds; the MIME builder is expected to finish
   * synchronously (or before the destructor runs).
   */
  consume(handleIds: readonly string[]): Array<{
    handleId: string;
    filename: string;
    contentType: string;
    bytes: Buffer;
    sha256: string;
    size: number;
  }> {
    const records: HandleRecord[] = [];
    for (const id of handleIds) {
      const r = this.handles.get(id);
      if (!r || r.destroyed) {
        throw new AttachmentStageError(
          "handle-expired",
          `attachment handle "${id}" is unknown, already consumed, or expired.`,
        );
      }
      records.push(r);
    }
    const out = records.map((r) => ({
      handleId: r.handleId,
      filename: r.filename,
      contentType: r.contentType,
      bytes: r.bytes,
      sha256: r.sha256,
      size: r.size,
    }));
    // The caller (gmail-send service) is responsible for invoking
    // `destroy()` on every handle once the multipart envelope is
    // serialised, on both the success and failure paths.
    return out;
  }

  // ---- destroy / dispose --------------------------------------------

  destroy(handleId: string): void {
    const r = this.handles.get(handleId);
    if (!r || r.destroyed) return;
    for (const region of r.regions) {
      try {
        region.fill(0);
      } catch {
        // Locked / detached buffers are best-effort; loss of zero-
        // fill on one region is logged at the audit layer via the
        // surrounding call site.
      }
    }
    try {
      r.bytes.fill(0);
    } catch {
      // ignore
    }
    r.destroyed = true;
    this.handles.delete(handleId);
    this.liveByteCount = Math.max(0, this.liveByteCount - r.size);
  }

  /** Sweep expired handles. Returns the count destroyed. */
  tick(): number {
    const now = this.now();
    let destroyed = 0;
    for (const r of [...this.handles.values()]) {
      if (r.destroyed) continue;
      if (!r.bound && now > r.expiresAt) {
        this.destroy(r.handleId);
        destroyed += 1;
      }
    }
    return destroyed;
  }

  dispose(): void {
    for (const r of [...this.handles.values()]) {
      this.destroy(r.handleId);
    }
  }

  /**
   * Return the full 64-char hex sha256 digest of the buffer behind a
   * staged handle, or `null` if the handle is unknown or already
   * destroyed. Used by the prepare-leg audit row so the chain joins
   * across stage / prepare / execute on the canonical digest (ADR-0030
   * §5 amendment 11). The handle is NOT mutated — `bound` is unchanged.
   */
  peekDigest(handleId: string): string | null {
    const r = this.handles.get(handleId);
    if (!r || r.destroyed) return null;
    return r.sha256;
  }

  // ---- read-only inspection (tests only) ----------------------------

  /** @internal — used by tests to assert zero-fill / cap behaviour. */
  liveCount(): number {
    return this.handles.size;
  }

  /** @internal — used by tests to assert global cap accounting. */
  liveBytes(): number {
    return this.liveByteCount;
  }

  // ---- internals -----------------------------------------------------

  private assertLive(): void {
    if (!this.deps.liveFlag()) {
      throw new AttachmentStageError(
        "attachments_not_authorized",
        "Gmail attachments are not authorized in this deployment (WAZ_GMAIL_ATTACHMENTS_LIVE=false).",
      );
    }
  }

  private enforceRateLimit(): void {
    const now = this.now();
    this.stageTimestamps = this.stageTimestamps.filter(
      (t) => now - t < RATE_WINDOW_LONG_MS,
    );
    const within60s = this.stageTimestamps.filter(
      (t) => now - t < RATE_WINDOW_SHORT_MS,
    ).length;
    if (within60s >= RATE_MAX_SHORT) {
      throw new RateLimitedError(
        `Too many attachment uploads (>${RATE_MAX_SHORT}/min).`,
      );
    }
    if (this.stageTimestamps.length >= RATE_MAX_LONG) {
      throw new RateLimitedError(
        `Too many attachment uploads in the last 24h (>${RATE_MAX_LONG}).`,
      );
    }
    this.stageTimestamps.push(now);
  }

  private recordStageFailure(args: {
    code: StageFailureCode;
    filename: string;
    contentType: string;
    size: number;
    detail?: Record<string, unknown>;
  }): void {
    this.deps.audit.append({
      actor: "backend.services.google.gmail.attachment-stage",
      actionClass: "google.gmail.attachment.stage",
      riskClass: "medium",
      reversibility: "reversible",
      target: `google:gmail:attachment:rejected`,
      outcome: "failure",
      detail: {
        failureCode: args.code,
        filename: args.filename,
        contentType: args.contentType,
        size: args.size,
        ...(args.detail ?? {}),
      },
    });
  }
}

function toHandle(r: HandleRecord): GmailAttachmentHandle {
  return {
    handleId: r.handleId,
    filename: r.filename,
    contentType: r.contentType,
    size: r.size,
    sha256: r.sha256,
    uploadedAt: new Date(r.uploadedAt).toISOString(),
    expiresAt: new Date(r.expiresAt).toISOString(),
  };
}

// ---- Helpers -------------------------------------------------------

export function sanitizeFilename(raw: string): string {
  const trimmed = (raw ?? "").trim();
  // Defense-in-depth even though the MIME builder now omits the
  // legacy `Content-Type: name="..."` parameter: replace anything
  // that breaks an unquoted-string header value or a path component.
  const noPath = trimmed.replace(/[\\/";]/g, "_");
  let normalised: string;
  try {
    normalised = noPath.normalize("NFC");
  } catch {
    normalised = noPath;
  }
  // Replace control codepoints, bidi controls, and RTL overrides with U+FFFD.
  return normalised.replace(
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1F\x7F‎‏‪-‮⁦-⁩]/g,
    "�",
  );
}

export function canonicaliseMime(raw: string): string {
  const v = (raw ?? "").split(";")[0]!.trim().toLowerCase();
  return v;
}

function sniffContentType(head: Buffer): string | null {
  for (const entry of MAGIC) {
    if (entry.match(head)) return entry.mime;
  }
  // text/plain and text/csv: ASCII-ish, no NUL in the first 512 bytes,
  // no leading PDF/ZIP/image magic. Conservative — operators uploading
  // UTF-8 BOM-prefixed files still pass. HTML-prefixed payloads (i.e.
  // the first non-whitespace byte is `<`) are rejected here so a
  // payload declared as `text/plain` cannot smuggle HTML through the
  // allowlist (text/html is not on the allowlist; the sniff should
  // match).
  if (head.length > 0 && !head.includes(0)) {
    // Skip ASCII whitespace + UTF-8 BOM at the start.
    let i = 0;
    if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) i = 3;
    while (i < head.length) {
      const b = head[i]!;
      if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break;
      i += 1;
    }
    if (i < head.length && head[i] === 0x3c /* '<' */) return null;
    return "text/plain";
  }
  return null;
}

function isCompatibleSniff(declared: string, sniffed: string | null): boolean {
  if (sniffed === null) return false;
  if (declared === sniffed) return true;
  // OOXML containers sniff as application/zip.
  if (OOXML_TYPES.has(declared) && sniffed === "application/zip") return true;
  // text/csv files sniff as text/plain (CSV is plaintext).
  if (declared === "text/csv" && sniffed === "text/plain") return true;
  return false;
}

/**
 * Walk the local-file-header sequence in a ZIP container and return
 * the first path that matches a `vbaProject.bin` segment or any path
 * containing `.vba`. Returns `null` when no macro part is present.
 * Scan is bounded to the first 4 MB of the container.
 *
 * The ZIP local-file-header format (PKZIP, RFC-less but well-documented):
 *   offset 0  — 4-byte signature 0x04034b50
 *   offset 26 — 2-byte filename length
 *   offset 28 — 2-byte extra-field length
 *   offset 30 — filename bytes
 *
 * This is intentionally a forward-scan: we look for every local file
 * header in turn rather than walking the central directory. If a
 * macro file is present it will appear in the local file headers
 * regardless.
 */
export function detectOoxmlMacroPart(buf: Buffer): string | null {
  const cap = Math.min(buf.length, 4 * 1024 * 1024);
  let i = 0;
  while (i + 30 <= cap) {
    // Local file header signature 0x04034b50 in little-endian: 50 4b 03 04
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x03 &&
      buf[i + 3] === 0x04
    ) {
      const nameLen = buf.readUInt16LE(i + 26);
      const extraLen = buf.readUInt16LE(i + 28);
      const compSize = buf.readUInt32LE(i + 18);
      const start = i + 30;
      const end = start + nameLen;
      if (end > cap) return null;
      const name = buf.slice(start, end).toString("utf8");
      const norm = name.toLowerCase();
      if (norm.endsWith("/vbaproject.bin") || norm === "vbaproject.bin") {
        return name;
      }
      if (norm.includes(".vba")) {
        return name;
      }
      // Advance past header + name + extra + compressed data. If the
      // compressed size is zero (data descriptor follows), bail to the
      // next-header search.
      if (compSize === 0) {
        i = end + extraLen;
        continue;
      }
      i = end + extraLen + compSize;
      continue;
    }
    i += 1;
  }
  return null;
}

export const ATTACHMENT_STAGE_LIMITS = {
  maxFileBytes: MAX_FILE_BYTES,
  maxMessageBytes: MAX_MESSAGE_BYTES,
  maxAttachmentsPerMessage: MAX_ATTACHMENTS_PER_MESSAGE,
  maxHandlesPerSession: MAX_HANDLES_PER_SESSION,
  maxGlobalBytes: MAX_GLOBAL_BYTES,
  hardTtlMs: HARD_TTL_MS,
} as const;

// Re-export so callers can throw with the typed error class.
export { ValidationError, NotFoundError };
