import { useEffect, useState } from "react";
import type {
  CalendarEventSnippet,
  CalendarSnippetsResponse,
  DriveFileSnippet,
  DriveSnippetsResponse,
  GmailSnippet,
  GmailSnippetsResponse,
  GoogleStatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../lib/api";
import { useFocus } from "./focus/context";
import type { FocusSelection } from "./focus/types";
import { useCommand } from "./command/context";

/**
 * GoogleRails — left-rail module that lists recent items from the
 * connected Gmail / Calendar / Drive surfaces. Items dispatch into
 * the Focus Panel via `useFocus()`; this module owns NO detail
 * rendering.
 *
 * The detail surfaces (Gmail message, Calendar event, Drive file)
 * live in `components/focus/renderers/*` and are looked up by kind
 * in `components/focus/registry.tsx`. Per root CLAUDE.md §13 there
 * is exactly one central detail surface (the Focus Panel) — never a
 * Google-specific one.
 *
 * History: until 2026-05-14 this file also hosted the monolithic
 * `GoogleWorkspace` component (rail + detail). That component was
 * removed when the generic Focus subsystem landed; its detail-
 * rendering responsibilities moved into the registry's renderers.
 */

export interface GoogleRailsProps {
  status: Loadable<GoogleStatusResponse>;
}

export function GoogleRails({ status }: GoogleRailsProps) {
  const { focus, toggleFocus } = useFocus();
  const { registerEntries } = useCommand();
  const onSelectGmail = (id: string) =>
    toggleFocus({ kind: "gmail-message", id });
  const onSelectCalendar = (id: string) =>
    toggleFocus({ kind: "calendar-event", id });
  const onSelectDrive = (id: string) => toggleFocus({ kind: "drive-file", id });
  const idForKind = (kind: FocusSelection["kind"]): string | null =>
    focus && focus.kind === kind ? focus.id : null;

  const [gmail, setGmail] = useState<Loadable<GmailSnippetsResponse>>({
    state: "loading",
  });
  const [calendar, setCalendar] = useState<Loadable<CalendarSnippetsResponse>>({
    state: "loading",
  });
  const [drive, setDrive] = useState<Loadable<DriveSnippetsResponse>>({
    state: "loading",
  });

  const connected =
    status.state === "ok" && status.value.state === "connected";

  useEffect(() => {
    if (!connected) {
      setGmail({ state: "ok", value: disconnectedEnvelope() as GmailSnippetsResponse });
      setCalendar({ state: "ok", value: disconnectedEnvelope() as CalendarSnippetsResponse });
      setDrive({ state: "ok", value: disconnectedEnvelope() as DriveSnippetsResponse });
      return;
    }
    let cancelled = false;
    setGmail({ state: "loading" });
    setCalendar({ state: "loading" });
    setDrive({ state: "loading" });
    void api.google
      .gmail(6)
      .then((v) => { if (!cancelled) setGmail({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setGmail(toErr(e)); });
    void api.google
      .calendar(5)
      .then((v) => { if (!cancelled) setCalendar({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setCalendar(toErr(e)); });
    void api.google
      .drive(5)
      .then((v) => { if (!cancelled) setDrive({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setDrive(toErr(e)); });
    return () => {
      cancelled = true;
    };
  }, [connected]);

  // Surface the loaded snippets so the command parser can resolve
  // queries like "open my calendar event with John" or
  // "open the email from Acme".
  useEffect(() => {
    if (gmail.state !== "ok" || gmail.value.state !== "connected") return;
    return registerEntries(
      "gmail-message",
      gmail.value.items.map((m) => ({
        id: m.id,
        label:
          `${m.subject ?? ""} ${m.fromName ?? ""} ${m.fromAddress ?? ""}`.trim(),
      })),
    );
  }, [registerEntries, gmail]);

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

  useEffect(() => {
    if (drive.state !== "ok" || drive.value.state !== "connected") return;
    return registerEntries(
      "drive-file",
      drive.value.items.map((f) => ({ id: f.id, label: f.name })),
    );
  }, [registerEntries, drive]);

  return (
    <>
      <RailPanel
        title="Inbox"
        subtitle="Gmail"
        count={countOf(gmail)}
        state={panelStateOf(gmail)}
      >
        <GmailList
          data={gmail}
          selectedId={idForKind("gmail-message")}
          onSelect={onSelectGmail}
        />
      </RailPanel>
      <RailPanel
        title="Calendar"
        subtitle="Upcoming"
        count={countOf(calendar)}
        state={panelStateOf(calendar)}
      >
        <CalendarList
          data={calendar}
          selectedId={idForKind("calendar-event")}
          onSelect={onSelectCalendar}
        />
      </RailPanel>
      <RailPanel
        title="Drive"
        subtitle="Recent"
        count={countOf(drive)}
        state={panelStateOf(drive)}
      >
        <DriveList
          data={drive}
          selectedId={idForKind("drive-file")}
          onSelect={onSelectDrive}
        />
      </RailPanel>
    </>
  );
}

// ---------- Rail chrome --------------------------------------------------

function RailPanel({
  title,
  subtitle,
  count,
  state,
  children,
}: {
  title: string;
  subtitle?: string;
  count: number | null;
  state: "loading" | "ready" | "disconnected" | "error";
  children: React.ReactNode;
}) {
  return (
    <article className={`waz-panel waz-panel-${state}`} aria-label={title}>
      <header className="waz-panel-head">
        <h3>{title}</h3>
        {subtitle ? <span className="waz-panel-sub">{subtitle}</span> : null}
        {count !== null ? (
          <span className="rail-count">{count}</span>
        ) : null}
        <span
          className={`waz-panel-dot waz-panel-dot-${state}`}
          aria-hidden="true"
        />
      </header>
      <div className="waz-panel-body waz-panel-body-rail">{children}</div>
    </article>
  );
}

function panelStateOf(
  data: Loadable<{ state: "connected" | "disconnected" }>,
): "loading" | "ready" | "disconnected" | "error" {
  if (data.state === "loading") return "loading";
  if (data.state === "error") return "error";
  return data.value.state === "connected" ? "ready" : "disconnected";
}

// ---------- Per-surface lists --------------------------------------------

function GmailList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<GmailSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="Inbox is empty." />;
  return (
    <ul className="gw-list" aria-label="Gmail messages">
      {items.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            className={m.id === selectedId ? "gw-row gw-row-active" : "gw-row"}
            onClick={() => onSelect(m.id)}
            aria-current={m.id === selectedId}
          >
            <GmailRow m={m} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function GmailRow({ m }: { m: GmailSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className={m.unread ? "gw-from gw-from-unread" : "gw-from"}>
          {m.fromName || m.fromAddress || "(unknown)"}
        </span>
        <span className="gw-when">{formatRelative(m.receivedAt)}</span>
      </div>
      <div className="gw-row-line">
        <span className={m.unread ? "gw-subj gw-subj-unread" : "gw-subj"}>
          {m.subject || "(no subject)"}
        </span>
      </div>
      <div className="gw-row-snippet">{m.snippet}</div>
    </>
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
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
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
          {e.allDay ? "DAY" : "EV"}
        </span>
      </div>
      <div className="gw-row-line">
        <span className="gw-when">{formatEventWindow(e.start, e.end, e.allDay)}</span>
      </div>
      {e.locationPreview || e.hasAttendees ? (
        <div className="gw-row-snippet">
          {e.locationPreview ? e.locationPreview : ""}
          {e.locationPreview && e.hasAttendees ? " · " : ""}
          {e.hasAttendees ? "others invited" : ""}
        </div>
      ) : null}
    </>
  );
}

function DriveList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<DriveSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="No recent files." />;
  return (
    <ul className="gw-list" aria-label="Recent Drive files">
      {items.map((f) => (
        <li key={f.id}>
          <button
            type="button"
            className={f.id === selectedId ? "gw-row gw-row-active" : "gw-row"}
            onClick={() => onSelect(f.id)}
            aria-current={f.id === selectedId}
          >
            <DriveRow f={f} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function DriveRow({ f }: { f: DriveFileSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className="gw-subj gw-subj-unread">{f.name}</span>
        <span className="gw-tag">{shortMime(f.mimeType)}</span>
      </div>
      <div className="gw-row-line">
        <span className="gw-when">Modified {formatRelative(f.modifiedAt)}</span>
      </div>
      <div className="gw-row-snippet">{f.mimeType}</div>
    </>
  );
}

// ---------- Shared primitives -------------------------------------------

function ListSkeleton() {
  return (
    <ul className="gw-skeleton" aria-hidden="true">
      <li /> <li /> <li /> <li />
    </ul>
  );
}

function ListMuted({ text }: { text: string }) {
  return <p className="gw-list-msg muted">{text}</p>;
}

function ListError({ message }: { message: string }) {
  return (
    <p className="gw-list-msg err" role="alert">
      {message}
    </p>
  );
}

// ---------- Helpers ------------------------------------------------------

function disconnectedEnvelope() {
  return {
    state: "disconnected" as const,
    reason: "Google is not connected. Click 'Connect Google' to start consent.",
    timestamp: new Date().toISOString(),
  };
}

function countOf(
  data: Loadable<{ state: "connected" | "disconnected"; items?: unknown[] }>,
): number | null {
  if (data.state !== "ok") return null;
  if (data.value.state !== "connected") return null;
  return Array.isArray(data.value.items) ? data.value.items.length : 0;
}

function toErr(e: unknown): Loadable<never> {
  const { message, code } = errorMessage(e);
  return { state: "error", message, code };
}

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  const m = Math.round(Math.abs(diff) / 60_000);
  if (m < 1) return diff >= 0 ? "just now" : "now";
  if (m < 60) return `${m}m${diff >= 0 ? " ago" : ""}`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h${diff >= 0 ? " ago" : ""}`;
  const d = Math.round(h / 24);
  return `${d}d${diff >= 0 ? " ago" : ""}`;
}

function formatEventWindow(start: string, end: string, allDay: boolean): string {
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

function shortMime(mime: string): string {
  if (!mime) return "FILE";
  if (mime.includes("spreadsheet")) return "XLS";
  if (mime.includes("document")) return "DOC";
  if (mime.includes("presentation")) return "PPT";
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("image")) return "IMG";
  if (mime.includes("video")) return "VID";
  if (mime.includes("audio")) return "AUD";
  if (mime.includes("folder")) return "DIR";
  if (mime.includes("zip") || mime.includes("compressed")) return "ZIP";
  return "FILE";
}
