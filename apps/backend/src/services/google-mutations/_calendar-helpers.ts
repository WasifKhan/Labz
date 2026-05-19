import type {
  CalendarAttendeeContract,
  CalendarEventPreparePayload,
  CalendarEventTimeInput,
  CalendarEventView,
} from "@labz/contracts";

import type {
  CalendarAttendeeInput,
  CalendarEventResource,
} from "../../providers/google/index.js";

import { stringOr } from "./_shared-helpers.js";

export function normalizeAttendee(
  a: CalendarAttendeeContract | CalendarAttendeeInput,
  selfEmail: string | null,
): CalendarAttendeeInput {
  const email = stringOr((a as { email?: unknown }).email).trim();
  const displayName = (a as { displayName?: string }).displayName;
  const explicitSelf = Boolean((a as { self?: boolean }).self);
  const matchSelf = selfEmail && email.toLowerCase() === selfEmail;
  return {
    email,
    displayName,
    self: explicitSelf || Boolean(matchSelf),
  };
}

/**
 * Pure classifier for calendar.event.modify attendee-tier split.
 * Returns the high-tier action class iff the resulting attendee set
 * contains any address other than `selfEmail`. Empty attendee sets
 * (self-only by definition) stay on the self-only tier.
 *
 * Inputs are the proposed FINAL attendee set after the modify is
 * applied (not the diff). Comparison is case-insensitive on the
 * local-part-trimmed address.
 *
 * NOTE: ADR-0009 §2 also escalates a modify to the shared tier when
 * the *pre-existing* event already has non-Labeeb attendees, even if
 * the modify removes them all — external invitees still see the
 * change (e.g., cancellation notices). This helper covers ONE side
 * of that OR (the post-modify set). Callers that need the full
 * ADR-correct semantics must OR this result with the same
 * classification applied to the current attendee set; see
 * `preparePrepareCalendarEventModify` for the call-site logic.
 */
export function classifyCalendarModifyAction(
  proposedAttendees: readonly string[],
  selfEmail: string,
): "google.calendar.event.modify" | "google.calendar.event.modify.shared" {
  const self = selfEmail.trim().toLowerCase();
  const hasNonSelf = proposedAttendees.some((raw) => {
    const addr = (raw ?? "").trim().toLowerCase();
    if (!addr) return false;
    return addr !== self;
  });
  return hasNonSelf
    ? "google.calendar.event.modify.shared"
    : "google.calendar.event.modify";
}

export function calendarToView(
  e: CalendarEventResource,
  selfEmail: string | null,
): CalendarEventView {
  return {
    summary: e.summary,
    description: e.description,
    location: e.location,
    start: e.start as CalendarEventTimeInput,
    end: e.end as CalendarEventTimeInput,
    attendees: e.attendees.map((a) => ({
      // ADR-0009 §5 + contracts/CalendarEventView.attendees docstring:
      // attendee emails are NEVER in the approval payload list — names
      // only. Substitute a structural placeholder when displayName is
      // missing rather than leaking the address. The self check still
      // consults email locally; only the rendered field is redacted.
      displayName: a.displayName ?? "(unnamed attendee)",
      self:
        Boolean(a.self) ||
        Boolean(selfEmail && a.email && a.email.toLowerCase() === selfEmail),
    })),
  };
}

export function summarizeCalendarChange(before: CalendarEventView, after: CalendarEventView): string {
  const parts: string[] = [];
  if (before.summary !== after.summary) parts.push("title changed");
  if (before.description !== after.description) parts.push("description changed");
  if (before.location !== after.location) parts.push("location changed");
  if (JSON.stringify(before.start) !== JSON.stringify(after.start)) parts.push("start changed");
  if (JSON.stringify(before.end) !== JSON.stringify(after.end)) parts.push("end changed");
  if (before.attendees.length !== after.attendees.length) {
    parts.push(
      after.attendees.length > before.attendees.length ? "attendees added" : "attendees removed",
    );
  }
  return parts.join("; ") || "no structural change";
}

export function renderCalendarPreview(payload: CalendarEventPreparePayload): string {
  const after = payload.after;
  const head = payload.before
    ? `Modify event (${payload.riskTier}): ${after.summary}`
    : `Create event: ${after.summary}`;
  return [
    head,
    `Start: ${after.start.dateTime ?? after.start.date ?? "(unknown)"}`,
    `End:   ${after.end.dateTime ?? after.end.date ?? "(unknown)"}`,
    `Location: ${after.location ?? "(none)"}`,
    `Attendees: ${after.attendees.length}${payload.hasExternalAttendees ? " (includes non-Labeeb)" : ""}`,
    `Structural: ${payload.structuralChangeSummary}`,
  ].join("\n");
}
