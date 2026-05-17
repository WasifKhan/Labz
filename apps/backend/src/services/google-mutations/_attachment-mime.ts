/**
 * MIME allowlist + content sniffing + filename sanitization for the
 * ADR-0030 attachment-stage service. Extracted from
 * `attachment-stage.ts` per the locked decomposition plan.
 *
 * The functions here are pure (no live-state reads, no audit
 * writes); they exist as building blocks for the staging service
 * in `_attachment-handle-store.ts`.
 */

export const ALLOWED_MIME_TYPES = new Set<string>([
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
export const MAGIC: Array<{ mime: string; match: (head: Buffer) => boolean }> = [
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

export const OOXML_TYPES = new Set<string>([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

export function canonicaliseMime(raw: string): string {
  const v = (raw ?? "").split(";")[0]!.trim().toLowerCase();
  return v;
}

export function sniffContentType(head: Buffer): string | null {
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

export function isCompatibleSniff(declared: string, sniffed: string | null): boolean {
  if (sniffed === null) return false;
  if (declared === sniffed) return true;
  // OOXML containers sniff as application/zip.
  if (OOXML_TYPES.has(declared) && sniffed === "application/zip") return true;
  // text/csv files sniff as text/plain (CSV is plaintext).
  if (declared === "text/csv" && sniffed === "text/plain") return true;
  return false;
}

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
