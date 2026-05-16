import type {
  CalendarEventSnippet,
  DriveFileSnippet,
  GmailAttachmentMeta,
  GmailMessageDetail,
  GmailMessageRecipient,
  GmailSnippet,
} from "@waz/contracts";

import { OAuthUpstreamError } from "./oauth-client.js";

/**
 * HTTP clients for Google surfaces.
 *
 * Read methods are unchanged from ADR-0004 (minimised shapes,
 * never propagate headers / bodies / attendee lists / attachments).
 *
 * Write methods are authorized by ADR-0009. Hard rules (see ADR-0009
 * §5 / docs/security/audit-logging.md):
 *   - Token + scope checks happen in the SERVICE layer; surface
 *     clients trust their inputs.
 *   - No SDK — every Google call is a `fetch` against the documented
 *     REST endpoint.
 *   - On HTTP errors, raise a typed `OAuthUpstreamError`.
 *   - Surface clients never log token material, never log bodies,
 *     attendee emails, or contact PII. Audit-log redaction is the
 *     caller's responsibility.
 *   - Read endpoints cap response shape; write endpoints accept
 *     pre-validated inputs and return only what callers need to
 *     build an audit entry (provider id + minimal canonical fields).
 */

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1";
const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";
const DRIVE_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const DOCS_BASE = "https://docs.googleapis.com/v1";
const PEOPLE_BASE = "https://people.googleapis.com/v1";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;

export interface SurfaceClientDeps {
  fetchImpl?: typeof fetch;
}

function authHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
}

async function getJson<T>(
  url: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  const res = await fetchImpl(url, { headers: authHeaders(accessToken) });
  if (!res.ok) {
    let code: string | null = null;
    try {
      const body = (await res.json()) as { error?: { status?: string; message?: string } };
      code = body?.error?.status ?? null;
    } catch {
      // ignore
    }
    throw new OAuthUpstreamError(res.status, code, `Google API ${res.status}`);
  }
  return (await res.json()) as T;
}

async function sendJson<TBody, TResponse>(
  url: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  accessToken: string,
  body: TBody | undefined,
  fetchImpl: typeof fetch,
): Promise<TResponse> {
  const init: RequestInit = {
    method,
    headers: {
      ...authHeaders(accessToken),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    let code: string | null = null;
    try {
      const errBody = (await res.json()) as { error?: { status?: string } };
      code = errBody?.error?.status ?? null;
    } catch {
      // ignore
    }
    throw new OAuthUpstreamError(res.status, code, `Google API ${method} ${res.status}`);
  }
  // DELETE often returns 204 with no body.
  if (res.status === 204) return undefined as TResponse;
  const text = await res.text();
  if (!text) return undefined as TResponse;
  return JSON.parse(text) as TResponse;
}

function clampLimit(n: number | undefined, maxOverride?: number): number {
  const max = maxOverride ?? MAX_LIMIT;
  if (typeof n !== "number" || !Number.isFinite(n)) return Math.min(DEFAULT_LIMIT, max);
  return Math.min(Math.max(Math.floor(n), 1), max);
}

// ---------- Gmail ----------------------------------------------------

interface GmailListResponse {
  messages?: Array<{ id: string; threadId: string }>;
  nextPageToken?: string;
}

interface GmailMessage {
  id: string;
  threadId: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: {
    headers?: Array<{ name: string; value: string }>;
  };
}

interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: {
    size?: number;
    data?: string;
    attachmentId?: string;
  };
  parts?: GmailMessagePart[];
}

interface GmailMessageFull extends GmailMessage {
  payload?: GmailMessagePart & {
    headers?: Array<{ name: string; value: string }>;
  };
}

interface GmailThread {
  id: string;
  messages?: Array<{ id: string }>;
}

export class GmailClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async listRecentInbox(
    accessToken: string,
    limit?: number,
    opts: { unreadOnly?: boolean } = {},
  ): Promise<{ items: GmailSnippet[]; partialFailures: number }> {
    const n = clampLimit(limit);
    const q = opts.unreadOnly ? "in:inbox is:unread" : "in:inbox";
    const list = await getJson<GmailListResponse>(
      `${GMAIL_BASE}/users/me/messages?maxResults=${n}&q=${encodeURIComponent(q)}`,
      accessToken,
      this.fetchImpl,
    );
    const ids = list.messages ?? [];
    const items: GmailSnippet[] = [];
    let partialFailures = 0;
    for (const m of ids) {
      try {
        const msg = await getJson<GmailMessage>(
          // metadata format keeps the response small and avoids body access.
          `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(m.id)}` +
            "?format=metadata&metadataHeaders=From&metadataHeaders=Subject",
          accessToken,
          this.fetchImpl,
        );
        items.push(toGmailSnippet(msg));
      } catch {
        partialFailures += 1;
      }
    }
    return { items, partialFailures };
  }

  /**
   * Full-corpus Gmail memory listing. Unlike `listRecentInbox`, this
   * intentionally paginates until Gmail has no more messages. The
   * service layer decides how to store/index the bodies; this client
   * only returns minimised metadata ids.
   */
  async listAllForMemory(
    accessToken: string,
  ): Promise<{ items: GmailSnippet[]; partialFailures: number }> {
    const ids: Array<{ id: string; threadId: string }> = [];
    let pageToken: string | null = null;
    do {
      const params = new URLSearchParams({
        maxResults: "500",
        includeSpamTrash: "true",
        fields: "nextPageToken,messages(id,threadId)",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const list = await getJson<GmailListResponse>(
        `${GMAIL_BASE}/users/me/messages?${params.toString()}`,
        accessToken,
        this.fetchImpl,
      );
      ids.push(...(list.messages ?? []));
      pageToken = list.nextPageToken ?? null;
    } while (pageToken);

    const items: GmailSnippet[] = [];
    let partialFailures = 0;
    for (const m of ids) {
      try {
        const msg = await getJson<GmailMessage>(
          `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(m.id)}` +
            "?format=metadata&metadataHeaders=From&metadataHeaders=Subject",
          accessToken,
          this.fetchImpl,
        );
        items.push(toGmailSnippet(msg));
      } catch {
        partialFailures += 1;
      }
    }
    return { items, partialFailures };
  }

  /**
   * Send a plain-text message using `users.messages.send`.
   * Requires the `gmail.modify` scope (ADR-0009 §1, subsumes
   * `gmail.send` per ADR-0006). The RFC-822 message is built
   * in-process; no body content is logged here.
   *
   * When `args.reply` is provided, the message attaches to the existing
   * thread (Gmail's `threadId` param) and includes the In-Reply-To /
   * References headers Gmail needs to render the message in-thread.
   * Plain-text + single-recipient constraints are preserved.
   */
  async sendPlainText(
    accessToken: string,
    args: {
      from: string;
      to: string;
      subject: string;
      text: string;
      reply?: {
        threadId: string;
        inReplyToMessageId: string;
        references: string | null;
      };
    },
  ): Promise<{ messageId: string; threadId: string }> {
    const raw = buildPlainTextMime({
      from: args.from,
      to: args.to,
      subject: args.subject,
      text: args.text,
      inReplyTo: args.reply?.inReplyToMessageId,
      references: args.reply?.references ?? args.reply?.inReplyToMessageId,
    });
    const payload: { raw: string; threadId?: string } = { raw };
    if (args.reply?.threadId) payload.threadId = args.reply.threadId;
    const res = await this.fetchImpl(
      `${GMAIL_BASE}/users/me/messages/send`,
      {
        method: "POST",
        headers: {
          ...authHeaders(accessToken),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      let code: string | null = null;
      try {
        const body = (await res.json()) as { error?: { status?: string } };
        code = body?.error?.status ?? null;
      } catch {
        // ignore
      }
      throw new OAuthUpstreamError(res.status, code, `Gmail send ${res.status}`);
    }
    const body = (await res.json()) as { id?: string; threadId?: string };
    return {
      messageId: body.id ?? "",
      threadId: body.threadId ?? "",
    };
  }

  /**
   * Fetch a single Gmail message in full format and return a typed
   * detail (headers, body text, attachment metadata, threading
   * headers). The plain-text body is extracted from the first
   * `text/plain` MIME part; HTML is intentionally not surfaced. Bytes
   * are never inlined into the response.
   */
  async getMessageDetail(
    accessToken: string,
    id: string,
  ): Promise<GmailMessageDetail | null> {
    try {
      const msg = await getJson<GmailMessageFull>(
        `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(id)}?format=full`,
        accessToken,
        this.fetchImpl,
      );
      const detail = toGmailMessageDetail(msg);
      // Best-effort thread message count — a separate GET keeps the
      // primary response slim. Failure here is non-fatal.
      try {
        const thread = await getJson<GmailThread>(
          `${GMAIL_BASE}/users/me/threads/${encodeURIComponent(detail.threadId)}?format=minimal`,
          accessToken,
          this.fetchImpl,
        );
        detail.threadMessageCount = (thread.messages ?? []).length || 1;
      } catch {
        detail.threadMessageCount = 1;
      }
      return detail;
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * Create a draft (`users.drafts.create`). Plain-text only, mirroring
   * the bounded blast radius from ADR-0006. The draft never auto-sends.
   * Requires `gmail.modify` (ADR-0009 §1).
   */
  async createDraft(
    accessToken: string,
    args: { from: string; to: string; subject: string; text: string },
  ): Promise<{ draftId: string; messageId: string; threadId: string }> {
    const raw = buildPlainTextMime(args);
    const body = (await sendJson<unknown, { id?: string; message?: { id?: string; threadId?: string } }>(
      `${GMAIL_BASE}/users/me/drafts`,
      "POST",
      accessToken,
      { message: { raw } },
      this.fetchImpl,
    )) ?? {};
    return {
      draftId: body.id ?? "",
      messageId: body.message?.id ?? "",
      threadId: body.message?.threadId ?? "",
    };
  }

  /**
   * Send a previously-built multipart/mixed MIME envelope via
   * `users.messages.send`. `mimeBody` MUST already be the full RFC
   * 2045 envelope (the MIME builder in
   * `services/google-mutations/mime-builder.ts` is the only sanctioned
   * producer). Encodes to base64url here so the wire request matches
   * the existing `sendPlainText` shape; never logs body content.
   * Requires `gmail.modify` (ADR-0030, inherits from ADR-0009 §1).
   */
  async sendMultipart(
    accessToken: string,
    args: {
      from: string;
      to: string;
      subject: string;
      mimeBody: string;
      reply?: { threadId: string };
    },
  ): Promise<{ messageId: string; threadId: string }> {
    void args.from;
    void args.to;
    void args.subject;
    const raw = Buffer.from(args.mimeBody, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const payload: { raw: string; threadId?: string } = { raw };
    if (args.reply?.threadId) payload.threadId = args.reply.threadId;
    const res = await this.fetchImpl(
      `${GMAIL_BASE}/users/me/messages/send`,
      {
        method: "POST",
        headers: {
          ...authHeaders(accessToken),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      let code: string | null = null;
      try {
        const body = (await res.json()) as { error?: { status?: string } };
        code = body?.error?.status ?? null;
      } catch {
        // ignore
      }
      throw new OAuthUpstreamError(res.status, code, `Gmail send ${res.status}`);
    }
    const body = (await res.json()) as { id?: string; threadId?: string };
    return {
      messageId: body.id ?? "",
      threadId: body.threadId ?? "",
    };
  }

  /**
   * Create a draft from a hand-rolled multipart/mixed MIME envelope.
   * Mirror of `sendMultipart` but targets `users.drafts.create`. The
   * draft never auto-sends.
   */
  async createDraftMultipart(
    accessToken: string,
    args: { from: string; to: string; subject: string; mimeBody: string },
  ): Promise<{ draftId: string; messageId: string; threadId: string }> {
    void args.from;
    void args.to;
    void args.subject;
    const raw = Buffer.from(args.mimeBody, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const body = (await sendJson<unknown, { id?: string; message?: { id?: string; threadId?: string } }>(
      `${GMAIL_BASE}/users/me/drafts`,
      "POST",
      accessToken,
      { message: { raw } },
      this.fetchImpl,
    )) ?? {};
    return {
      draftId: body.id ?? "",
      messageId: body.message?.id ?? "",
      threadId: body.message?.threadId ?? "",
    };
  }

  /**
   * Add and / or remove labels on a single message via
   * `users.messages.modify`. Requires `gmail.modify`.
   */
  async modifyMessageLabels(
    accessToken: string,
    messageId: string,
    args: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ): Promise<{ messageId: string; labelIds: string[] }> {
    const body = (await sendJson<unknown, { id?: string; labelIds?: string[] }>(
      `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(messageId)}/modify`,
      "POST",
      accessToken,
      {
        addLabelIds: args.addLabelIds ?? [],
        removeLabelIds: args.removeLabelIds ?? [],
      },
      this.fetchImpl,
    )) ?? {};
    return {
      messageId: body.id ?? messageId,
      labelIds: body.labelIds ?? [],
    };
  }

  /**
   * Fetch the raw bytes of a single attachment on a message via
   * `users.messages.attachments.get`. The response carries the data
   * as base64url; we decode here so the route layer can stream actual
   * bytes. Returns null when the attachment id is unknown (404).
   */
  async getAttachment(
    accessToken: string,
    messageId: string,
    attachmentId: string,
  ): Promise<{ bytes: Buffer; size: number } | null> {
    try {
      const body = await getJson<{ size?: number; data?: string }>(
        `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(messageId)}` +
          `/attachments/${encodeURIComponent(attachmentId)}`,
        accessToken,
        this.fetchImpl,
      );
      const data = body.data ?? "";
      if (!data) return null;
      // Gmail returns base64url ("-" / "_" instead of "+" / "/"). Node
      // accepts base64url since v16.
      const bytes = Buffer.from(data, "base64url");
      return { bytes, size: body.size ?? bytes.byteLength };
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * Move a message to Gmail trash (reversible within Gmail's 30-day
   * retention window). `users.messages.trash`.
   */
  async trashMessage(
    accessToken: string,
    messageId: string,
  ): Promise<{ messageId: string }> {
    const body = (await sendJson<undefined, { id?: string }>(
      `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(messageId)}/trash`,
      "POST",
      accessToken,
      undefined,
      this.fetchImpl,
    )) ?? {};
    return { messageId: body.id ?? messageId };
  }

  /**
   * Permanently delete a message (bypasses trash; irreversible).
   * `users.messages.delete`.
   */
  async deleteMessage(
    accessToken: string,
    messageId: string,
  ): Promise<{ messageId: string }> {
    await sendJson<undefined, void>(
      `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(messageId)}`,
      "DELETE",
      accessToken,
      undefined,
      this.fetchImpl,
    );
    return { messageId };
  }

  /**
   * Best-effort: GET a single message's metadata so the caller can
   * confirm a recently-received confirmation email exists. Returns
   * null when the id cannot be resolved.
   */
  async getMessageMetadata(
    accessToken: string,
    id: string,
  ): Promise<GmailSnippet | null> {
    try {
      const msg = await getJson<GmailMessage>(
        `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(id)}` +
          "?format=metadata&metadataHeaders=From&metadataHeaders=Subject",
        accessToken,
        this.fetchImpl,
      );
      return toGmailSnippet(msg);
    } catch {
      return null;
    }
  }
}

/**
 * Build a minimal RFC-2822 message body and base64url-encode it
 * the way Gmail's API expects. Plain-text only by design; HTML and
 * attachments are out of scope per ADR-0006 (preserved by ADR-0009).
 */
function buildPlainTextMime(args: {
  from: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string | null;
}): string {
  const headers = [
    `From: ${sanitizeHeader(args.from)}`,
    `To: ${sanitizeHeader(args.to)}`,
    `Subject: ${encodeRfc2047(args.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 7bit",
  ];
  if (args.inReplyTo) {
    headers.push(`In-Reply-To: ${sanitizeHeader(args.inReplyTo)}`);
  }
  if (args.references) {
    headers.push(`References: ${sanitizeHeader(args.references)}`);
  }
  const message = `${headers.join("\r\n")}\r\n\r\n${args.text}`;
  return Buffer.from(message, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function sanitizeHeader(value: string): string {
  // Strip CR/LF to prevent header injection — the validation layer
  // upstream already rejects these, but defence in depth is cheap.
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeRfc2047(value: string): string {
  // ASCII fast-path keeps the header readable. Anything non-ASCII
  // gets the base64 "=?UTF-8?B?…?=" encoding Gmail expects.
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7E]*$/.test(value)) return sanitizeHeader(value);
  const b64 = Buffer.from(value, "utf8").toString("base64");
  return `=?UTF-8?B?${b64}?=`;
}

function toGmailSnippet(msg: GmailMessage): GmailSnippet {
  const headers = msg.payload?.headers ?? [];
  const fromHeader = headers.find((h) => h.name.toLowerCase() === "from")?.value ?? "";
  const subjectHeader = headers.find((h) => h.name.toLowerCase() === "subject")?.value ?? "(no subject)";
  const { name, address } = parseFromHeader(fromHeader);
  const internal = Number(msg.internalDate ?? "0");
  return {
    id: msg.id,
    threadId: msg.threadId,
    fromName: name ?? address ?? "(unknown sender)",
    fromAddress: address ?? "",
    subject: subjectHeader,
    snippet: (msg.snippet ?? "").slice(0, 240),
    receivedAt: internal ? new Date(internal).toISOString() : new Date(0).toISOString(),
    unread: (msg.labelIds ?? []).includes("UNREAD"),
  };
}

function parseFromHeader(raw: string): { name: string | null; address: string | null } {
  // Matches: "Name" <addr@host>, Name <addr@host>, or bare addr@host.
  const angle = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (angle) {
    return { name: (angle[1] ?? "").trim() || null, address: (angle[2] ?? "").trim() || null };
  }
  if (raw.includes("@")) {
    return { name: null, address: raw.trim() };
  }
  return { name: raw.trim() || null, address: null };
}

function parseRecipientList(raw: string): GmailMessageRecipient[] {
  if (!raw) return [];
  // Split on commas not inside quoted display names. Conservative
  // single-pass: tolerates `"Name, Inc" <a@x>` because we strip after
  // splitting if quotes are unbalanced — Gmail rarely emits weird
  // header formats here.
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let current = "";
  for (const ch of raw) {
    if (ch === '"') inQuote = !inQuote;
    if (ch === "<") depth += 1;
    if (ch === ">") depth = Math.max(0, depth - 1);
    if (ch === "," && !inQuote && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current);
  return parts
    .map((p) => parseFromHeader(p.trim()))
    .filter((r) => r.address || r.name)
    .map((r) => ({
      name: r.name ?? "",
      address: r.address ?? "",
    }));
}

function findHeader(
  headers: Array<{ name: string; value: string }> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const match = headers.find((h) => h.name.toLowerCase() === name.toLowerCase());
  return match?.value ?? null;
}

function decodeBase64UrlSafe(b64: string): string {
  if (!b64) return "";
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  try {
    return Buffer.from(normalized, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function extractPlainTextBody(part: GmailMessagePart | undefined): string {
  const parts: string[] = [];
  collectPlainTextBodies(part, parts);
  return parts.join("\n\n");
}

function collectPlainTextBodies(
  part: GmailMessagePart | undefined,
  out: string[],
): void {
  if (!part) return;
  if (part.mimeType === "text/plain" && part.body?.data) {
    const text = decodeBase64UrlSafe(part.body.data).trim();
    if (text) out.push(text);
  }
  for (const sub of part.parts ?? []) {
    collectPlainTextBodies(sub, out);
  }
}

function collectAttachments(
  part: GmailMessagePart | undefined,
  out: GmailAttachmentMeta[],
): void {
  if (!part) return;
  if (part.filename && part.body?.attachmentId) {
    out.push({
      attachmentId: part.body.attachmentId,
      filename: part.filename,
      mimeType: part.mimeType ?? "application/octet-stream",
      size: typeof part.body.size === "number" ? part.body.size : null,
    });
  }
  for (const sub of part.parts ?? []) collectAttachments(sub, out);
}

function toGmailMessageDetail(msg: GmailMessageFull): GmailMessageDetail {
  const headers = msg.payload?.headers ?? [];
  const fromHeader = findHeader(headers, "From") ?? "";
  const toHeader = findHeader(headers, "To") ?? "";
  const ccHeader = findHeader(headers, "Cc") ?? "";
  const dateHeader = findHeader(headers, "Date");
  const subjectHeader = findHeader(headers, "Subject") ?? "(no subject)";
  const messageIdHeader = findHeader(headers, "Message-Id") ?? findHeader(headers, "Message-ID");
  const referencesHeader = findHeader(headers, "References");
  const fromParsed = parseFromHeader(fromHeader);
  const attachments: GmailAttachmentMeta[] = [];
  collectAttachments(msg.payload, attachments);
  const bodyText = extractPlainTextBody(msg.payload).trim();
  const internalMs = Number(msg.internalDate ?? "0");
  const receivedAt = dateHeader
    ? new Date(dateHeader).toISOString()
    : internalMs
      ? new Date(internalMs).toISOString()
      : new Date(0).toISOString();
  return {
    id: msg.id,
    threadId: msg.threadId,
    from: {
      name: fromParsed.name ?? fromParsed.address ?? "(unknown sender)",
      address: fromParsed.address ?? "",
    },
    to: parseRecipientList(toHeader),
    cc: parseRecipientList(ccHeader),
    subject: subjectHeader,
    receivedAt,
    unread: (msg.labelIds ?? []).includes("UNREAD"),
    bodyText,
    snippet: (msg.snippet ?? "").slice(0, 240),
    attachments,
    messageIdHeader,
    referencesHeader,
    threadMessageCount: 1,
  };
}

// ---------- Calendar -------------------------------------------------

interface CalendarListResponse {
  items?: Array<{
    id: string;
    summary?: string;
    start?: { date?: string; dateTime?: string };
    end?: { date?: string; dateTime?: string };
    location?: string;
    attendees?: Array<{ email?: string; self?: boolean }>;
  }>;
}

export interface CalendarAttendeeInput {
  /** Email address. Surface clients trust this; the service layer validates. */
  email: string;
  /** Optional display name. */
  displayName?: string;
  /** True if Wasif is this attendee. */
  self?: boolean;
}

export interface CalendarEventInput {
  summary: string;
  description?: string;
  location?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  attendees?: CalendarAttendeeInput[];
}

export type CalendarEventModification = Partial<CalendarEventInput>;

export interface CalendarEventResource {
  id: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  attendees: CalendarAttendeeInput[];
  htmlLink: string | null;
  status: string | null;
  etag: string | null;
}

interface CalendarApiEvent {
  id?: string;
  etag?: string;
  status?: string;
  htmlLink?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  attendees?: Array<{ email?: string; displayName?: string; self?: boolean; responseStatus?: string }>;
}

function toCalendarResource(e: CalendarApiEvent): CalendarEventResource {
  return {
    id: e.id ?? "",
    summary: e.summary ?? "(no title)",
    description: e.description ?? null,
    location: e.location ?? null,
    start: e.start ?? {},
    end: e.end ?? {},
    attendees: (e.attendees ?? []).map((a) => ({
      email: a.email ?? "",
      displayName: a.displayName,
      self: a.self,
    })),
    htmlLink: e.htmlLink ?? null,
    status: e.status ?? null,
    etag: e.etag ?? null,
  };
}

export class CalendarClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async listUpcomingPrimary(
    accessToken: string,
    limit?: number,
    nowIso?: string,
  ): Promise<{ items: CalendarEventSnippet[] }> {
    const n = clampLimit(limit);
    const now = nowIso ?? new Date().toISOString();
    const params = new URLSearchParams({
      maxResults: String(n),
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: now,
    });
    const data = await getJson<CalendarListResponse>(
      `${CALENDAR_BASE}/calendars/primary/events?${params.toString()}`,
      accessToken,
      this.fetchImpl,
    );
    const items = (data.items ?? []).map<CalendarEventSnippet>((e) => {
      const allDay = Boolean(e.start?.date);
      const start = e.start?.dateTime ?? e.start?.date ?? "";
      const end = e.end?.dateTime ?? e.end?.date ?? "";
      // attendees are minimised to a boolean: "are there others?".
      const hasAttendees = (e.attendees ?? []).some(
        (a) => a && a.self !== true && typeof a.email === "string",
      );
      const locationPreview = (e.location ?? "").slice(0, 80);
      return {
        id: e.id,
        summary: e.summary ?? "(no title)",
        start,
        end,
        allDay,
        locationPreview,
        hasAttendees,
      };
    });
    return { items };
  }

  /**
   * Read a single event in full — needed at prepare time so the
   * service layer can build a before/after diff for the approval
   * preview (ADR-0009 §3) and decide the attendee-tier (ADR-0009 §2).
   */
  async getEvent(
    accessToken: string,
    eventId: string,
    calendarId = "primary",
  ): Promise<CalendarEventResource | null> {
    try {
      const e = await getJson<CalendarApiEvent>(
        `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
        accessToken,
        this.fetchImpl,
      );
      return toCalendarResource(e);
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  async createEvent(
    accessToken: string,
    input: CalendarEventInput,
    calendarId = "primary",
  ): Promise<CalendarEventResource> {
    const body = await sendJson<CalendarEventInput, CalendarApiEvent>(
      `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
      "POST",
      accessToken,
      input,
      this.fetchImpl,
    );
    return toCalendarResource(body ?? {});
  }

  async modifyEvent(
    accessToken: string,
    eventId: string,
    patch: CalendarEventModification,
    calendarId = "primary",
  ): Promise<CalendarEventResource> {
    const body = await sendJson<CalendarEventModification, CalendarApiEvent>(
      `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      "PATCH",
      accessToken,
      patch,
      this.fetchImpl,
    );
    return toCalendarResource(body ?? {});
  }

  async deleteEvent(
    accessToken: string,
    eventId: string,
    calendarId = "primary",
  ): Promise<{ eventId: string }> {
    await sendJson<undefined, void>(
      `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      "DELETE",
      accessToken,
      undefined,
      this.fetchImpl,
    );
    return { eventId };
  }
}

// ---------- Drive ----------------------------------------------------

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
  const boundary = `waz-drive-${Math.random().toString(36).slice(2)}-${Date.now()}`;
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

// ---------- Docs -----------------------------------------------------

/**
 * `documents.batchUpdate` request shape — opaque to this client. The
 * service layer builds the request from a validated diff payload; the
 * surface client passes it through. See ADR-0009 §5: only structural
 * summary + content hash is logged, never diff text.
 */
export interface DocsBatchUpdateRequest {
  requests: Array<Record<string, unknown>>;
  writeControl?: Record<string, unknown>;
}

export interface DocsBatchUpdateResponse {
  documentId: string;
  replies: Array<Record<string, unknown>>;
}

interface DocsApiDocument {
  documentId?: string;
  title?: string;
  revisionId?: string;
  body?: { content?: Array<Record<string, unknown>> };
}

export class DocsClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  /**
   * Read a document — needed at prepare time so the service layer
   * can render the structural summary that the approval card shows
   * and that the audit-log discipline (ADR-0009 §5) records.
   */
  async getDocument(
    accessToken: string,
    documentId: string,
  ): Promise<{
    documentId: string;
    title: string;
    revisionId: string | null;
    body: { content: Array<Record<string, unknown>> } | null;
  } | null> {
    try {
      const doc = await getJson<DocsApiDocument>(
        `${DOCS_BASE}/documents/${encodeURIComponent(documentId)}`,
        accessToken,
        this.fetchImpl,
      );
      return {
        documentId: doc.documentId ?? documentId,
        title: doc.title ?? "(untitled)",
        revisionId: doc.revisionId ?? null,
        body: doc.body ? { content: doc.body.content ?? [] } : null,
      };
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  async modifyDocument(
    accessToken: string,
    documentId: string,
    request: DocsBatchUpdateRequest,
  ): Promise<DocsBatchUpdateResponse> {
    const body = await sendJson<DocsBatchUpdateRequest, { documentId?: string; replies?: Array<Record<string, unknown>> }>(
      `${DOCS_BASE}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      "POST",
      accessToken,
      request,
      this.fetchImpl,
    );
    return {
      documentId: body?.documentId ?? documentId,
      replies: body?.replies ?? [],
    };
  }
}

// ---------- Contacts (People API) -----------------------------------

export interface ContactInput {
  givenName?: string;
  familyName?: string;
  emails?: Array<{ value: string; type?: string }>;
  phoneNumbers?: Array<{ value: string; type?: string }>;
  organizations?: Array<{ name?: string; title?: string }>;
  notes?: string;
}

export interface ContactResource {
  resourceName: string;
  etag: string | null;
  displayName: string;
  emails: Array<{ value: string; type: string | null }>;
  phoneNumbers: Array<{ value: string; type: string | null }>;
  organizations: Array<{ name: string | null; title: string | null }>;
}

interface PeopleApiPerson {
  resourceName?: string;
  etag?: string;
  names?: Array<{ givenName?: string; familyName?: string; displayName?: string; metadata?: { primary?: boolean } }>;
  emailAddresses?: Array<{ value?: string; type?: string }>;
  phoneNumbers?: Array<{ value?: string; type?: string }>;
  organizations?: Array<{ name?: string; title?: string }>;
  biographies?: Array<{ value?: string }>;
}

function toContactResource(p: PeopleApiPerson): ContactResource {
  const primaryName =
    (p.names ?? []).find((n) => n.metadata?.primary) ?? (p.names ?? [])[0];
  const display =
    primaryName?.displayName ??
    [primaryName?.givenName, primaryName?.familyName].filter(Boolean).join(" ").trim() ??
    "";
  return {
    resourceName: p.resourceName ?? "",
    etag: p.etag ?? null,
    displayName: display || "(unnamed)",
    emails: (p.emailAddresses ?? []).map((e) => ({
      value: e.value ?? "",
      type: e.type ?? null,
    })),
    phoneNumbers: (p.phoneNumbers ?? []).map((n) => ({
      value: n.value ?? "",
      type: n.type ?? null,
    })),
    organizations: (p.organizations ?? []).map((o) => ({
      name: o.name ?? null,
      title: o.title ?? null,
    })),
  };
}

function toPeopleApiPerson(input: ContactInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.givenName || input.familyName) {
    out.names = [
      {
        givenName: input.givenName ?? "",
        familyName: input.familyName ?? "",
      },
    ];
  }
  if (input.emails && input.emails.length > 0) {
    out.emailAddresses = input.emails.map((e) => ({
      value: e.value,
      type: e.type,
    }));
  }
  if (input.phoneNumbers && input.phoneNumbers.length > 0) {
    out.phoneNumbers = input.phoneNumbers.map((p) => ({
      value: p.value,
      type: p.type,
    }));
  }
  if (input.organizations && input.organizations.length > 0) {
    out.organizations = input.organizations.map((o) => ({
      name: o.name,
      title: o.title,
    }));
  }
  if (input.notes) {
    out.biographies = [{ value: input.notes, contentType: "TEXT_PLAIN" }];
  }
  return out;
}

const PEOPLE_PERSON_FIELDS =
  "names,emailAddresses,phoneNumbers,organizations,biographies";

export class ContactsClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async getContact(
    accessToken: string,
    resourceName: string,
  ): Promise<ContactResource | null> {
    try {
      const body = await getJson<PeopleApiPerson>(
        `${PEOPLE_BASE}/${resourceName}?personFields=${encodeURIComponent(PEOPLE_PERSON_FIELDS)}`,
        accessToken,
        this.fetchImpl,
      );
      return toContactResource(body);
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  async createContact(
    accessToken: string,
    input: ContactInput,
  ): Promise<ContactResource> {
    const body = await sendJson<Record<string, unknown>, PeopleApiPerson>(
      `${PEOPLE_BASE}/people:createContact?personFields=${encodeURIComponent(PEOPLE_PERSON_FIELDS)}`,
      "POST",
      accessToken,
      toPeopleApiPerson(input),
      this.fetchImpl,
    );
    return toContactResource(body ?? {});
  }

  /**
   * People API requires `updatePersonFields` to enumerate which
   * field categories are being changed. The caller passes the keys
   * it set; we translate to the API field mask.
   */
  async modifyContact(
    accessToken: string,
    resourceName: string,
    etag: string,
    input: ContactInput,
  ): Promise<ContactResource> {
    const fields: string[] = [];
    if (input.givenName !== undefined || input.familyName !== undefined) fields.push("names");
    if (input.emails !== undefined) fields.push("emailAddresses");
    if (input.phoneNumbers !== undefined) fields.push("phoneNumbers");
    if (input.organizations !== undefined) fields.push("organizations");
    if (input.notes !== undefined) fields.push("biographies");
    const params = new URLSearchParams({
      updatePersonFields: fields.join(","),
      personFields: PEOPLE_PERSON_FIELDS,
    });
    const requestBody = { ...toPeopleApiPerson(input), etag };
    const body = await sendJson<Record<string, unknown>, PeopleApiPerson>(
      `${PEOPLE_BASE}/${resourceName}:updateContact?${params.toString()}`,
      "PATCH",
      accessToken,
      requestBody,
      this.fetchImpl,
    );
    return toContactResource(body ?? {});
  }

  async deleteContact(
    accessToken: string,
    resourceName: string,
  ): Promise<{ resourceName: string }> {
    await sendJson<undefined, void>(
      `${PEOPLE_BASE}/${resourceName}:deleteContact`,
      "DELETE",
      accessToken,
      undefined,
      this.fetchImpl,
    );
    return { resourceName };
  }
}
