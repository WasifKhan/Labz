import type { FocusCard } from "@labz/contracts";

import type { GoogleService } from "../../google/index.js";

const MIN_LIMIT = 1;
const MAX_LIMIT = 10;

export interface ResolveCalendarInput {
  limit: number;
}

export interface ResolveCalendarOutput {
  ok: boolean;
  reason: string;
  focus: FocusCard | null;
}

/**
 * Calendar-upcoming handler. Calls the existing GoogleService snippet
 * endpoint (which carries its own audit + scope-check). When the
 * envelope is disconnected we don't emit a focus card — chat replies
 * to the user that the integration isn't ready.
 */
export async function resolveCalendarUpcoming(
  google: GoogleService,
  input: ResolveCalendarInput,
): Promise<ResolveCalendarOutput> {
  const limit = Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.round(input.limit) || 3));
  let envelope;
  try {
    envelope = await google.calendarUpcoming(limit);
  } catch (err) {
    return {
      ok: false,
      reason: `calendar-fetch-failed:${err instanceof Error ? err.name : "unknown"}`,
      focus: null,
    };
  }
  if (envelope.state !== "connected") {
    return { ok: false, reason: `calendar-${envelope.state}`, focus: null };
  }
  const focus: FocusCard = {
    kind: "calendar-upcoming",
    limit,
    events: envelope.items.slice(0, limit),
    fetchedAt: envelope.fetchedAt,
    auditId: envelope.auditId,
  };
  return { ok: true, reason: "ok", focus };
}
