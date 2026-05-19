import { createHash, randomBytes } from "node:crypto";

/**
 * Hand-rolled RFC 2045 / 2046 / 2047 / 2231 MIME builder for the
 * Gmail send + draft-create attachment surface (ADR-0030 §6).
 *
 * Surface intentionally narrow:
 *   - exactly one `multipart/mixed` envelope
 *   - one `text/plain; charset=utf-8` body part
 *   - N file parts with `Content-Transfer-Encoding: base64`
 *
 * Invariants the function signature enforces:
 *   - `attachments[].bytes` MUST come from the AttachmentStageService
 *     handle store; the caller is responsible for routing only handle-
 *     resolved buffers here (ADR-0030 §3.1 single-path invariant).
 *   - The function refuses to attach a buffer whose live sha256 does
 *     not match the supplied `sha256` — the prepare-leg binding from
 *     ADR-0030 §5 amendment 11.
 *   - The function NEVER reads from disk, NEVER touches a network, and
 *     NEVER logs. Errors throw; the caller decides whether and how to
 *     surface them.
 */

export interface MimeBuilderAttachment {
  /** Sanitized display string (NFC + control-replaced) — same as on the approval card. */
  filename: string;
  /** Canonical MIME on the ADR-0030 §2 allowlist. */
  contentType: string;
  bytes: Buffer;
  /** Hex digest of `bytes`; checked verbatim before serialisation. */
  sha256: string;
}

export interface MimeBuilderArgs {
  from: string;
  to: string;
  subject: string;
  textBody: string;
  attachments: MimeBuilderAttachment[];
  /** Optional reply-thread headers — mirror the existing plain-text builder. */
  inReplyTo?: string;
  references?: string | null;
}

const BASE64_LINE_WIDTH = 76;
const CRLF = "\r\n";

/**
 * Build a multipart/mixed MIME envelope ready for Gmail's
 * `users.messages.send` (base64url-encoded by the caller).
 *
 * Returns the serialised envelope as a UTF-8 string. CRLF line
 * endings throughout; final boundary terminator emitted.
 */
export function buildMultipartMime(args: MimeBuilderArgs): string {
  for (const a of args.attachments) {
    const live = createHash("sha256").update(a.bytes).digest("hex");
    if (live !== a.sha256) {
      throw new Error(
        `mime-builder: sha256 mismatch for "${a.filename}" — prepare-leg binding violated (ADR-0030 §5).`,
      );
    }
  }
  const boundary = generateBoundary();
  const headers = [
    `From: ${sanitizeHeader(args.from)}`,
    `To: ${sanitizeHeader(args.to)}`,
    `Subject: ${encodeSubject(args.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  if (args.inReplyTo) headers.push(`In-Reply-To: ${sanitizeHeader(args.inReplyTo)}`);
  if (args.references) headers.push(`References: ${sanitizeHeader(args.references)}`);

  const parts: string[] = [];
  parts.push(headers.join(CRLF));
  parts.push("");
  parts.push("This is a multipart message in MIME format.");
  parts.push("");

  // ---- Body part -----------------------------------------------------
  const bodyAscii = isAscii(args.textBody);
  const bodyEncoding = bodyAscii ? "7bit" : "quoted-printable";
  const bodyPayload = bodyAscii ? args.textBody : quotedPrintable(args.textBody);
  parts.push(`--${boundary}`);
  parts.push("Content-Type: text/plain; charset=utf-8");
  parts.push(`Content-Transfer-Encoding: ${bodyEncoding}`);
  parts.push("");
  parts.push(bodyPayload);
  parts.push("");

  // ---- File parts ----------------------------------------------------
  // Note: the legacy `Content-Type: ...; name="..."` parameter is
  // intentionally omitted. It is informational and unquoted-string-
  // unsafe; modern mail clients read the RFC 2231 percent-encoded
  // `filename*` from `Content-Disposition` instead.
  for (const a of args.attachments) {
    parts.push(`--${boundary}`);
    const nameParam = encodeRfc2231Param(a.filename);
    parts.push(`Content-Type: ${sanitizeHeader(a.contentType)}`);
    parts.push("Content-Transfer-Encoding: base64");
    parts.push(`Content-Disposition: attachment; filename*=UTF-8''${nameParam}`);
    parts.push("");
    parts.push(chunkBase64(a.bytes));
    parts.push("");
  }

  parts.push(`--${boundary}--`);
  parts.push("");
  return parts.join(CRLF);
}

/**
 * Generate a URL-safe boundary marker. RFC 2046 §5.1.1 permits a wide
 * character set; we restrict to base64url alphabet (minus `=`) so the
 * boundary never collides with a base64-encoded attachment line.
 */
function generateBoundary(): string {
  const raw = randomBytes(18).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `labz-mime-${raw}`;
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/**
 * RFC 2047 encoded-word for the Subject header. ASCII passes through
 * unchanged; anything non-ASCII gets the `=?UTF-8?B?…?=` form Gmail
 * accepts. CR / LF are stripped from the input before encoding.
 */
function encodeSubject(value: string): string {
  const sanitized = sanitizeHeader(value);
  if (isAscii(sanitized)) return sanitized;
  const b64 = Buffer.from(sanitized, "utf8").toString("base64");
  return `=?UTF-8?B?${b64}?=`;
}

function isAscii(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7E\r\n\t]*$/.test(value);
}

/**
 * RFC 2231 §4 / §5 `filename*=UTF-8''…` parameter encoding. Percent-
 * encodes every byte outside a conservative "attr-char" set so the
 * value rides through a header line without quoting confusion.
 */
function encodeRfc2231Param(value: string): string {
  const safe = stripControl(value);
  const bytes = Buffer.from(safe, "utf8");
  let out = "";
  for (const b of bytes) {
    if (
      (b >= 0x30 && b <= 0x39) || // 0-9
      (b >= 0x41 && b <= 0x5a) || // A-Z
      (b >= 0x61 && b <= 0x7a) || // a-z
      b === 0x2d || // -
      b === 0x2e || // .
      b === 0x5f || // _
      b === 0x7e //   ~
    ) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

/** Strip CR/LF and any C0/C1 control codepoints from a header value. */
function stripControl(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x1F\x7F]+/g, "");
}

function chunkBase64(bytes: Buffer): string {
  const b64 = bytes.toString("base64");
  if (b64.length === 0) return "";
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += BASE64_LINE_WIDTH) {
    lines.push(b64.slice(i, i + BASE64_LINE_WIDTH));
  }
  return lines.join(CRLF);
}

/**
 * Minimal RFC 2045 §6.7 quoted-printable encoder. Used only when the
 * plain-text body contains non-ASCII codepoints. Encodes anything
 * outside printable ASCII; soft-wraps at 76 chars per line.
 */
function quotedPrintable(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  const enc: string[] = [];
  let lineLen = 0;
  const pushChunk = (chunk: string) => {
    if (lineLen + chunk.length > 75) {
      enc.push("=");
      enc.push(CRLF);
      lineLen = 0;
    }
    enc.push(chunk);
    lineLen += chunk.length;
    if (chunk === CRLF) lineLen = 0;
  };
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    if (b === 0x0d && bytes[i + 1] === 0x0a) {
      enc.push(CRLF);
      lineLen = 0;
      i += 1;
      continue;
    }
    if (b === 0x0a) {
      enc.push(CRLF);
      lineLen = 0;
      continue;
    }
    if ((b >= 0x21 && b <= 0x7e && b !== 0x3d) || b === 0x20 || b === 0x09) {
      pushChunk(String.fromCharCode(b));
    } else {
      pushChunk(`=${b.toString(16).toUpperCase().padStart(2, "0")}`);
    }
  }
  return enc.join("");
}
