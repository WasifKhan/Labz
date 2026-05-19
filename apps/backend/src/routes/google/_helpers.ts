import type { GmailReplyContext } from "@labz/contracts";

import { ValidationError } from "../../errors.js";

export function parseReplyContext(raw: unknown): GmailReplyContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const threadId = typeof obj.threadId === "string" ? obj.threadId.trim() : "";
  const inReplyToMessageId =
    typeof obj.inReplyToMessageId === "string" ? obj.inReplyToMessageId.trim() : "";
  if (!threadId || !inReplyToMessageId) return undefined;
  // Reject any header injection attempts. The send pipeline also
  // sanitises, but defence-in-depth keeps the route layer honest.
  if (/[\r\n]/.test(threadId) || /[\r\n]/.test(inReplyToMessageId)) {
    throw new ValidationError(
      "replyTo.threadId / replyTo.inReplyToMessageId must not contain newlines",
    );
  }
  const references =
    typeof obj.references === "string" && !/[\r\n]/.test(obj.references)
      ? obj.references
      : null;
  const sourceRaw =
    typeof obj.sourceMessageId === "string" ? obj.sourceMessageId.trim() : "";
  if (sourceRaw && /[\r\n]/.test(sourceRaw)) {
    throw new ValidationError(
      "replyTo.sourceMessageId must not contain newlines",
    );
  }
  return {
    threadId,
    inReplyToMessageId,
    references,
    ...(sourceRaw ? { sourceMessageId: sourceRaw } : {}),
  };
}

export function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n;
}

export function parseBoolFlag(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

// ---- Attachment streaming helpers ------------------------------------

/**
 * MIME types that are safe to render inline in the browser. Everything
 * else gets `Content-Disposition: attachment` regardless of the
 * client's `disposition` preference, so a malicious upstream MIME
 * (e.g. `text/html`, `image/svg+xml`) cannot land XSS in the
 * frontend's origin.
 */
const INLINE_SAFE_MIME = new Set<string>([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
]);

export function isInlineSafeMime(mime: string): boolean {
  return INLINE_SAFE_MIME.has(mime.toLowerCase().split(";")[0]?.trim() ?? "");
}

/**
 * Choose the MIME type to serve. Known-safe types pass through. Any
 * other type is downgraded to `application/octet-stream` so the
 * browser treats the bytes as opaque and never tries to interpret
 * them (combined with `X-Content-Type-Options: nosniff`).
 */
export function pickServeMime(rawMime: string): string {
  const lower = (rawMime || "").toLowerCase().split(";")[0]?.trim() ?? "";
  if (INLINE_SAFE_MIME.has(lower)) return lower;
  // Allow a small allow-list of common downloadables to keep their
  // identity so the user's OS picks the right app on save. They will
  // still be served with `Content-Disposition: attachment` below.
  if (
    lower === "application/zip" ||
    lower === "application/msword" ||
    lower === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    lower === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    lower === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    lower === "text/csv"
  ) {
    return lower;
  }
  return "application/octet-stream";
}

/**
 * Build an RFC 5987-encoded `Content-Disposition` value so non-ASCII
 * filenames survive transport. The ASCII fallback strips characters
 * that would break the simple `filename=` form.
 */
export function contentDispositionHeader(
  kind: "inline" | "attachment",
  filename: string,
): string {
  const cleaned = filename.replace(/[\r\n"\\/]/g, "_").trim() || "attachment";
  const ascii = cleaned.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(cleaned);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
