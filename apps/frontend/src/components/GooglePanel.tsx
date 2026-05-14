import { useEffect, useState } from "react";
import type {
  CalendarSnippetsResponse,
  DriveSnippetsResponse,
  GmailSnippetsResponse,
  GoogleStatusResponse,
  IntegrationDescriptor,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../lib/api";
import { IntegrationCard, type ConnectionState } from "./IntegrationCard";

export interface GooglePanelProps {
  integrations: Loadable<IntegrationDescriptor[]>;
}

/**
 * Renders three Google-surface cards. When the backend reports
 * Google as connected (ADR-0004), the cards fetch real read-only
 * snippets via the typed `/api/google/*` endpoints. Otherwise, the
 * cards stay clearly in "not connected" mode and show a Connect
 * button (no third-party calls happen here — the click navigates
 * to the backend, which generates the consent URL).
 */
export function GooglePanel({ integrations }: GooglePanelProps) {
  const registryNote = resolveRegistryNote(integrations);
  const [status, setStatus] = useState<Loadable<GoogleStatusResponse>>({ state: "loading" });
  const [gmail, setGmail] = useState<Loadable<GmailSnippetsResponse>>({ state: "loading" });
  const [calendar, setCalendar] = useState<Loadable<CalendarSnippetsResponse>>({ state: "loading" });
  const [drive, setDrive] = useState<Loadable<DriveSnippetsResponse>>({ state: "loading" });

  useEffect(() => {
    let cancelled = false;
    function load(): Promise<void> {
      return api.google
        .status()
        .then((s) => {
          if (cancelled) return;
          setStatus({ state: "ok", value: s });
          if (s.state === "connected") {
            void api.google.gmail()
              .then((v) => { if (!cancelled) setGmail({ state: "ok", value: v }); })
              .catch((e) => { if (!cancelled) setGmail(toErr(e)); });
            void api.google.calendar()
              .then((v) => { if (!cancelled) setCalendar({ state: "ok", value: v }); })
              .catch((e) => { if (!cancelled) setCalendar(toErr(e)); });
            void api.google.drive()
              .then((v) => { if (!cancelled) setDrive({ state: "ok", value: v }); })
              .catch((e) => { if (!cancelled) setDrive(toErr(e)); });
          } else {
            const env = disconnectedSnippet(s.reason);
            setGmail({ state: "ok", value: env as GmailSnippetsResponse });
            setCalendar({ state: "ok", value: env as CalendarSnippetsResponse });
            setDrive({ state: "ok", value: env as DriveSnippetsResponse });
          }
        })
        .catch((e) => { if (!cancelled) setStatus(toErr(e)); });
    }
    void load();
    return () => { cancelled = true; };
  }, []);

  const overall = overallState(status, registryNote);

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Google</h2>
        <p className="panel-sub">
          Gmail · Calendar · Drive — read-only snippets per ADR-0004.
          No write actions are exposed.
        </p>
        <GoogleControls status={status} />
      </header>
      <div className="card-grid">
        <IntegrationCard
          title="Gmail"
          subtitle="Recent inbox"
          icon={<MailIcon />}
          state={overall.state}
          stateNote={overall.note}
          devLabel="GET /api/google/gmail/recent"
        >
          <GmailBody data={gmail} />
        </IntegrationCard>

        <IntegrationCard
          title="Calendar"
          subtitle="Next on the schedule"
          icon={<CalIcon />}
          state={overall.state}
          stateNote={overall.note}
          devLabel="GET /api/google/calendar/upcoming"
        >
          <CalendarBody data={calendar} />
        </IntegrationCard>

        <IntegrationCard
          title="Drive"
          subtitle="Recent files"
          icon={<DocIcon />}
          state={overall.state}
          stateNote={overall.note}
          devLabel="GET /api/google/drive/recent"
        >
          <DriveBody data={drive} />
        </IntegrationCard>
      </div>
    </section>
  );
}

function GoogleControls({ status }: { status: Loadable<GoogleStatusResponse> }) {
  if (status.state !== "ok") return null;
  const s = status.value;
  if (s.state === "connected") {
    return (
      <div className="panel-controls">
        <span className="muted">
          Connected{s.identity?.email ? ` as ${s.identity.email}` : ""}
        </span>
        <button
          type="button"
          className="link"
          onClick={() => {
            void api.google.disconnect().then(() => window.location.reload());
          }}
        >
          Disconnect
        </button>
      </div>
    );
  }
  return (
    <div className="panel-controls">
      <span className="muted">Not connected</span>
      <button
        type="button"
        className="link"
        disabled={s.state === "not-configured"}
        onClick={() => {
          void api.google.authUrl().then((u) => {
            window.location.href = u.url;
          });
        }}
      >
        Connect Google
      </button>
    </div>
  );
}

function GmailBody({ data }: { data: Loadable<GmailSnippetsResponse> }) {
  if (data.state === "loading") return <Skeleton lines={3} />;
  if (data.state === "error") return <ErrorBody note={data.message} />;
  if (data.value.state === "disconnected")
    return <DisconnectedBody reason={data.value.reason} />;
  if (data.value.items.length === 0) return <Empty label="Inbox is empty." />;
  return (
    <ul className="snippet-list" aria-label="Recent Gmail messages">
      {data.value.items.map((m) => (
        <li key={m.id} className="snippet-row">
          {m.unread ? <span className="snippet-tag">NEW</span> : <span className="snippet-tag muted">—</span>}
          <div className="snippet-main">
            <p className="snippet-primary">
              {m.fromName || m.fromAddress} · <span className="muted">{m.fromAddress}</span>
            </p>
            <p className="snippet-secondary">
              <strong>{m.subject}</strong> — {m.snippet}
            </p>
          </div>
          <span className="snippet-meta">{formatRelative(m.receivedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

function CalendarBody({ data }: { data: Loadable<CalendarSnippetsResponse> }) {
  if (data.state === "loading") return <Skeleton lines={2} />;
  if (data.state === "error") return <ErrorBody note={data.message} />;
  if (data.value.state === "disconnected")
    return <DisconnectedBody reason={data.value.reason} />;
  if (data.value.items.length === 0) return <Empty label="No upcoming events." />;
  const next = data.value.items[0]!;
  return (
    <div className="event-preview" aria-label="Upcoming calendar event">
      <span className="snippet-tag">NEXT</span>
      <p className="event-title">{next.summary}</p>
      <p className="event-when muted">
        {formatEventWindow(next.start, next.end, next.allDay)}
        {next.locationPreview ? ` · ${next.locationPreview}` : ""}
        {next.hasAttendees ? " · others invited" : ""}
      </p>
      {data.value.items.length > 1 ? (
        <ul className="snippet-list compact" aria-label="Later upcoming events">
          {data.value.items.slice(1).map((e) => (
            <li key={e.id} className="snippet-row">
              <span className="snippet-tag muted">{e.allDay ? "DAY" : "EV"}</span>
              <div className="snippet-main">
                <p className="snippet-primary">{e.summary}</p>
                <p className="snippet-secondary muted">
                  {formatEventWindow(e.start, e.end, e.allDay)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function DriveBody({ data }: { data: Loadable<DriveSnippetsResponse> }) {
  if (data.state === "loading") return <Skeleton lines={3} />;
  if (data.state === "error") return <ErrorBody note={data.message} />;
  if (data.value.state === "disconnected")
    return <DisconnectedBody reason={data.value.reason} />;
  if (data.value.items.length === 0) return <Empty label="No recent files." />;
  return (
    <ul className="snippet-list" aria-label="Recent Drive files">
      {data.value.items.map((f) => (
        <li key={f.id} className="snippet-row">
          <span className="snippet-tag">{shortMime(f.mimeType)}</span>
          <div className="snippet-main">
            <p className="snippet-primary">
              {f.webViewLink ? (
                <a href={f.webViewLink} target="_blank" rel="noreferrer">
                  {f.name}
                </a>
              ) : (
                f.name
              )}
            </p>
            <p className="snippet-secondary muted">{f.mimeType}</p>
          </div>
          <span className="snippet-meta">{formatRelative(f.modifiedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

function overallState(
  status: Loadable<GoogleStatusResponse>,
  registryNote: string | null,
): { state: ConnectionState; note: string } {
  if (status.state === "loading") return { state: "loading", note: "Checking Google status…" };
  if (status.state === "error") return { state: "error", note: status.message };
  if (status.value.state === "connected") return { state: "connected", note: status.value.reason };
  if (status.value.state === "error") return { state: "error", note: status.value.reason };
  return { state: "disconnected", note: registryNote ?? status.value.reason };
}

function resolveRegistryNote(
  ints: Loadable<IntegrationDescriptor[]>,
): string | null {
  if (ints.state !== "ok") return null;
  return ints.value.find((i) => i.id === "google")?.notes ?? null;
}

function disconnectedSnippet(reason: string) {
  // Same shape works for all three envelopes (the disconnected branch
  // is identical regardless of item type).
  return { state: "disconnected" as const, reason, timestamp: new Date().toISOString() };
}

function toErr(e: unknown): Loadable<never> {
  const { message, code } = errorMessage(e);
  return { state: "error", message, code };
}

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  if (m < 1) return diff >= 0 ? "just now" : "now";
  if (m < 60) return `${m}m${diff >= 0 ? " ago" : ""}`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h${diff >= 0 ? " ago" : ""}`;
  const d = Math.round(h / 24);
  return `${d}d${diff >= 0 ? " ago" : ""}`;
}

function formatEventWindow(start: string, end: string, allDay: boolean): string {
  if (allDay) {
    return `All day · ${start}`;
  }
  const s = new Date(start);
  const e = new Date(end);
  if (!Number.isFinite(s.getTime())) return start;
  const day = s.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = s.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const endTime = Number.isFinite(e.getTime())
    ? e.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : "";
  return `${day} · ${time}${endTime ? ` – ${endTime}` : ""}`;
}

function shortMime(mime: string): string {
  if (mime.includes("spreadsheet")) return "XLS";
  if (mime.includes("document")) return "DOC";
  if (mime.includes("presentation")) return "PPT";
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("image")) return "IMG";
  if (mime.includes("folder")) return "DIR";
  return "FILE";
}

function DisconnectedBody({ reason }: { reason: string }) {
  return (
    <p className="muted" role="status">
      {reason}
    </p>
  );
}

function Empty({ label }: { label: string }) {
  return <p className="muted">{label}</p>;
}

function Skeleton({ lines }: { lines: number }) {
  return (
    <ul className="skeleton" aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <li key={i} className="skeleton-line" />
      ))}
    </ul>
  );
}

function ErrorBody({ note }: { note?: string }) {
  return (
    <p className="error" role="alert">
      {note ?? "Could not load integration data."}
    </p>
  );
}

function MailIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3.5 6 12 13 20.5 6" />
    </svg>
  );
}
function CalIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 9h18M8 3v4M16 3v4" />
    </svg>
  );
}
function DocIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </svg>
  );
}
