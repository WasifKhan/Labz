import { useEffect, useState } from "react";
import type { CalendarEventDetail } from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

export function CalendarEventRenderer({ eventId }: { eventId: string }) {
  const [state, setState] = useState<Loadable<CalendarEventDetail>>({
    state: "loading",
  });

  useEffect(() => {
    let cancelled = false;
    setState({ state: "loading" });
    void api.google
      .calendarEvent(eventId)
      .then((res) => {
        if (cancelled) return;
        if (res.state === "connected") {
          setState({ state: "ok", value: res.event });
        } else {
          setState({ state: "error", message: res.reason });
        }
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  if (state.state === "loading") {
    return <p className="muted body-msg">Loading event…</p>;
  }
  if (state.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {state.message}
      </p>
    );
  }
  const e = state.value;
  return (
    <article className="focus-event">
      <header className="focus-event-head">
        <h2>{e.summary || "(untitled event)"}</h2>
        <p className="muted">
          {e.start} {e.end ? `→ ${e.end}` : ""}
          {e.allDay ? " · all day" : ""}
        </p>
        {e.location ? <p className="muted">📍 {e.location}</p> : null}
      </header>
      {e.description ? (
        <pre className="gw-mail-body">{e.description}</pre>
      ) : null}
      {e.attendees && e.attendees.length > 0 ? (
        <section aria-label="Attendees">
          <h3 className="focus-bank-sub">Attendees ({e.attendees.length})</h3>
          <ul className="focus-event-attendees">
            {e.attendees.map((a) => (
              <li key={a.email}>
                {a.displayName || a.email}
                {a.responseStatus ? ` · ${a.responseStatus}` : ""}
                {a.self ? " · you" : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {e.htmlLink ? (
        <p>
          <a href={e.htmlLink} target="_blank" rel="noopener noreferrer">
            Open in Google Calendar ↗
          </a>
        </p>
      ) : null}
    </article>
  );
}
