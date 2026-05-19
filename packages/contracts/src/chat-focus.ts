// ---------- Chat-driven Focus cards -----------------------------------
//
// When the backend chat-router (two-pass classifier → tool handler)
// produces a structured side-effect to show in the Focus Panel, it
// returns a FocusCard alongside the natural-language reply on
// /api/chat. The frontend dispatches the matching FocusSelection.
//
// Each card carries enough data to render without a second round-trip.
// Adding a new card kind = one variant here + one renderer mapping.

import type { CalendarEventSnippet } from "./google.js";
import type { MemoryRecord } from "./memory.js";

/** Which body of memory the search ran against. */
export type MemoryScope = "diary" | "long_term" | "belief_system" | "any";

/**
 * Lightweight projection of a MemoryRecord for the Focus Panel.
 * We don't ship the full record — content + provenance is enough
 * to render the hit list.
 */
export interface MemoryHit {
  id: string;
  kind: MemoryRecord["kind"];
  content: string;
  source: MemoryRecord["source"];
  sourceLabel: string;
  salience: number;
}

/**
 * Discriminated union of every card the chat router can emit.
 *
 * Backend invariant: identity resolution ("us"/"me"/"yourself"/Labeeb/Labz
 * → labeeb.k1112@gmail.com) happens server-side before populating
 * gmail-compose.to. The frontend never resolves identity.
 *
 * Backend invariant: gmail-compose is a PREVIEW only. Send still
 * routes through the ADR-0006 fresh-per-call approval card; this
 * card just pre-fills the composer.
 */
export type FocusCard =
  | {
      kind: "gmail-compose";
      /** Resolved primary recipient (already mapped from "self"). */
      to: string;
      subject: string;
      body: string;
    }
  | {
      kind: "calendar-upcoming";
      /** Number of events the user asked for (clamped 1..10). */
      limit: number;
      events: CalendarEventSnippet[];
      /** ISO timestamp the events were fetched. */
      fetchedAt: string;
      /** Audit-log entry id for the read. */
      auditId: string;
    }
  | {
      kind: "memory-search";
      /** Echoed query string after normalisation. */
      query: string;
      scope: MemoryScope;
      hits: MemoryHit[];
    };
