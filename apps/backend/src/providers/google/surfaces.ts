import type {
  CalendarEventSnippet,
  DriveFileSnippet,
  GmailSnippet,
} from "@waz/contracts";

import { OAuthUpstreamError } from "./oauth-client.js";

/**
 * Read-only HTTP clients for the three foundation Google surfaces.
 *
 * Hard rules (ADR-0004 / docs/integrations/google.md):
 *   - Read-only. Never issue a non-GET against a Google API here.
 *   - Minimise the response shape at the boundary; never propagate
 *     headers, bodies, attendee lists, or attachments upstream.
 *   - Cap the number of records returned. Loose pagination is not
 *     a foundation-slice feature.
 *   - On HTTP errors, raise a typed `OAuthUpstreamError` with the
 *     status code and an upstream-message-free error string so the
 *     caller can decide what to log and what to surface.
 */

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1";
const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";
const DRIVE_BASE = "https://www.googleapis.com/drive/v3";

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

function clampLimit(n: number | undefined): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.floor(n), 1), MAX_LIMIT);
}

// ---------- Gmail ----------------------------------------------------

interface GmailListResponse {
  messages?: Array<{ id: string; threadId: string }>;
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

export class GmailClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async listRecentInbox(
    accessToken: string,
    limit?: number,
  ): Promise<{ items: GmailSnippet[]; partialFailures: number }> {
    const n = clampLimit(limit);
    const list = await getJson<GmailListResponse>(
      `${GMAIL_BASE}/users/me/messages?maxResults=${n}&q=${encodeURIComponent("in:inbox")}`,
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
   * Send a plain-text message using `users.messages.send`.
   * Requires the `gmail.send` scope (ADR-0006). The RFC-822 message
   * is built in-process; no body content is logged here.
   */
  async sendPlainText(
    accessToken: string,
    args: { from: string; to: string; subject: string; text: string },
  ): Promise<{ messageId: string; threadId: string }> {
    const raw = buildPlainTextMime(args);
    const res = await this.fetchImpl(
      `${GMAIL_BASE}/users/me/messages/send`,
      {
        method: "POST",
        headers: {
          ...authHeaders(accessToken),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw }),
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
 * attachments are out of scope per ADR-0006.
 */
function buildPlainTextMime(args: {
  from: string;
  to: string;
  subject: string;
  text: string;
}): string {
  const headers = [
    `From: ${sanitizeHeader(args.from)}`,
    `To: ${sanitizeHeader(args.to)}`,
    `Subject: ${encodeRfc2047(args.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 7bit",
  ];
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
}

// ---------- Drive ----------------------------------------------------

interface DriveListResponse {
  files?: Array<{
    id: string;
    name?: string;
    mimeType?: string;
    modifiedTime?: string;
    webViewLink?: string;
  }>;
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
}
