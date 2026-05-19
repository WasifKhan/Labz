import { useEffect } from "react";
import type {
  CalendarEventSnippet,
  CalendarSnippetsResponse,
} from "@labz/contracts";

import { type Loadable } from "../../../lib/api";
import { useCommand } from "../../command/context";
import { ListError, ListMuted, ListSkeleton, RailPanel } from "./_chrome";
import { countOf, panelStateOf } from "./useGoogleRail";

/**
 * Calendar rail — list of the next handful of Google Calendar events.
 * Pure render — data envelope is supplied by `useGoogleRail`.
 *
 * Display invariants:
 *  - Tag column uses full words: "All day" / "Event" (never "AD" or
 *    a single-letter glyph).
 *  - Time formatting is locale-aware; `formatEventWindow` keeps the
 *    same shape it had pre-split so the rail row visually matches.
 */
export interface CalendarRailProps {
  calendar: Loadable<CalendarSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function CalendarRail({
  calendar,
  selectedId,
  onSelect,
}: CalendarRailProps) {
  const { registerEntries } = useCommand();

  useEffect(() => {
    if (calendar.state !== "ok" || calendar.value.state !== "connected") return;
    return registerEntries(
      "calendar-event",
      calendar.value.items.map((e) => ({
        id: e.id,
        label: `${e.summary ?? ""} ${e.locationPreview ?? ""}`.trim(),
      })),
    );
  }, [registerEntries, calendar]);

  return (
    <RailPanel
      title="Calendar"
      subtitle="Upcoming"
      count={countOf(calendar)}
      state={panelStateOf(calendar)}
    >
      <CalendarList
        data={calendar}
        selectedId={selectedId}
        onSelect={onSelect}
      />
    </RailPanel>
  );
}

function CalendarList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<CalendarSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected")
    return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="No upcoming events." />;
  return (
    <ul className="gw-list" aria-label="Upcoming calendar events">
      {items.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            className={e.id === selectedId ? "gw-row gw-row-active" : "gw-row"}
            onClick={() => onSelect(e.id)}
            aria-current={e.id === selectedId}
          >
            <CalendarRow e={e} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function CalendarRow({ e }: { e: CalendarEventSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className="gw-subj gw-subj-unread">{e.summary}</span>
        <span className={e.allDay ? "gw-tag" : "gw-tag gw-tag-time"}>
          {e.allDay ? "All day" : "Event"}
        </span>
      </div>
      <div className="gw-row-line gw-row-cal-meta">
        <span className="gw-when">
          {formatEventWindow(e.start, e.end, e.allDay)}
        </span>
        {e.locationPreview ? (
          <span className="gw-cal-loc" title={e.locationPreview}>
            · {e.locationPreview}
          </span>
        ) : null}
      </div>
    </>
  );
}

function formatEventWindow(
  start: string,
  end: string,
  allDay: boolean,
): string {
  if (allDay) return `All day · ${start}`;
  const s = new Date(start);
  if (!Number.isFinite(s.getTime())) return start;
  const day = s.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const time = s.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const endTime = end
    ? new Date(end).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      })
    : "";
  return `${day} · ${time}${endTime ? ` – ${endTime}` : ""}`;
}
