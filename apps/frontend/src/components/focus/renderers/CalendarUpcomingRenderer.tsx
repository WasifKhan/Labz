import type { CalendarEventSnippet } from "@labz/contracts";

import { useFocus } from "../context";

/**
 * Focus renderer for a chat-router-dispatched list of upcoming
 * calendar events. The events are already fetched server-side and
 * passed in the FocusSelection payload — this renderer is pure
 * presentation. Clicking an event swaps the focus to a single
 * `calendar-event` selection so the existing detail renderer takes
 * over.
 */
export interface CalendarUpcomingRendererProps {
  events: CalendarEventSnippet[];
  limit: number;
  fetchedAt: string;
}

export function CalendarUpcomingRenderer({
  events,
  limit,
  fetchedAt,
}: CalendarUpcomingRendererProps) {
  const { setFocus } = useFocus();
  return (
    <div className="focus-pane focus-pane--calendar-upcoming">
      <header className="focus-pane-header">
        <h2>Next {Math.min(limit, events.length)} events</h2>
        <p className="muted">
          Fetched {formatRelative(fetchedAt)} from your primary calendar.
        </p>
      </header>
      {events.length === 0 ? (
        <p className="muted">Nothing on the calendar.</p>
      ) : (
        <ul className="focus-list calendar-upcoming-list">
          {events.map((ev) => (
            <li key={ev.id}>
              <button
                type="button"
                className="focus-list-row"
                onClick={() => setFocus({ kind: "calendar-event", id: ev.id })}
                aria-label={`Open ${ev.summary}`}
              >
                <span className="calendar-upcoming-when">{formatWhen(ev)}</span>
                <span className="calendar-upcoming-summary">
                  {ev.summary || "(no title)"}
                </span>
                {ev.locationPreview ? (
                  <span className="calendar-upcoming-location muted">
                    {ev.locationPreview}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatWhen(ev: CalendarEventSnippet): string {
  if (ev.allDay) {
    return formatDateOnly(ev.start);
  }
  const d = new Date(ev.start);
  if (Number.isNaN(d.getTime())) return ev.start;
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  const time = d.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (sameDay) return `Today · ${time}`;
  const date = d.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${date} · ${time}`;
}

function formatDateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  })} · all day`;
}

function formatRelative(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "just now";
  const diffMs = Date.now() - d.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 30) return "just now";
  if (sec < 90) return "a moment ago";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h ago`;
  return d.toLocaleString();
}
