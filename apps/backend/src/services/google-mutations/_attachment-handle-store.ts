import { createHash, randomUUID } from "node:crypto";
import type { GmailAttachmentHandle, GmailAttachmentPreviewEntry } from "@labz/contracts";

import {
  ForbiddenError,
  RateLimitedError,
} from "../../errors.js";

import type { AuditLog } from "../audit.js";
import { assertAllow } from "../permissions.js";

import {
  HARD_TTL_MS,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_BYTES,
  MAX_GLOBAL_BYTES,
  MAX_HANDLES_PER_SESSION,
  MAX_MESSAGE_BYTES,
  RATE_MAX_LONG,
  RATE_MAX_SHORT,
  RATE_WINDOW_LONG_MS,
  RATE_WINDOW_SHORT_MS,
  type StageFailureCode,
} from "./_attachment-limits.js";
import {
  ALLOWED_MIME_TYPES,
  OOXML_TYPES,
  canonicaliseMime,
  detectOoxmlMacroPart,
  isCompatibleSniff,
  sanitizeFilename,
  sniffContentType,
} from "./_attachment-mime.js";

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
 *
 * Per the locked decomposition plan, the class body is kept intact
 * (live-state fields are too entangled to extract one-by-one). The
 * pure constants/MIME helpers live in `_attachment-limits.ts` and
 * `_attachment-mime.ts`.
 */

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
        "Gmail attachments are not authorized in this deployment (LABZ_GMAIL_ATTACHMENTS_LIVE=false).",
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
