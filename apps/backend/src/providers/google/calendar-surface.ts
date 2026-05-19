import type { CalendarEventSnippet } from "@labz/contracts";

import { OAuthUpstreamError } from "./oauth-client.js";
import {
  CALENDAR_BASE,
  type SurfaceClientDeps,
  clampLimit,
  getJson,
  sendJson,
} from "./_http.js";

/**
 * Calendar surface client. See providers/google/surfaces.ts for the
 * ADR-0004 / ADR-0009 preamble. This file owns CalendarClient and
 * Calendar-specific public input / output shapes.
 */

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
  /** True if Labeeb is this attendee. */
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
