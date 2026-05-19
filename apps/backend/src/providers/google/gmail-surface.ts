import type {
  GmailAttachmentMeta,
  GmailMessageDetail,
  GmailMessageRecipient,
  GmailSnippet,
} from "@labz/contracts";

import { OAuthUpstreamError } from "./oauth-client.js";
import {
  GMAIL_BASE,
  type SurfaceClientDeps,
  authHeaders,
  clampLimit,
  getJson,
  sendJson,
} from "./_http.js";

/**
 * Gmail surface client. See providers/google/surfaces.ts for the
 * ADR-0004 / ADR-0009 preamble. This file owns the GmailClient class
 * and Gmail-specific file-local DTOs / parsers.
 */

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
