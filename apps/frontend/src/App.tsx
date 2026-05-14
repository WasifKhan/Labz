import { useEffect, useMemo, useState } from "react";
import type {
  CalendarSnippetsResponse,
  DriveSnippetsResponse,
  GmailSnippetsResponse,
  GoogleStatusResponse,
  HealthResponse,
  PersonalContextSource,
  StatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "./lib/api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { WazPresence, type WazState } from "./components/WazPresence";
import { WazPrompt } from "./components/WazPrompt";
import { BankingPanel } from "./components/BankingPanel";

/**
 * Waz home — single-screen personal command surface.
 *
 * Layout: a CSS grid that places WazPresence in the center of a
 * desktop viewport and surrounds it with capability panels (identity,
 * Gmail, Calendar, Drive, system). Designed to fit a normal desktop
 * without scrolling; falls back to a stacked layout on narrow widths.
 *
 * Required-integration failures (per ADR-0007) surface as a single
 * named banner at the top, not as silently-degraded panels.
 */
export function App() {
  const [wazState, setWazState] = useState<WazState>("idle");
  const [health, setHealth] = useState<Loadable<HealthResponse>>({ state: "loading" });
  const [status, setStatus] = useState<Loadable<StatusResponse>>({ state: "loading" });
  const [gstatus, setGstatus] = useState<Loadable<GoogleStatusResponse>>({ state: "loading" });
  const [gmail, setGmail] = useState<Loadable<GmailSnippetsResponse>>({ state: "loading" });
  const [calendar, setCalendar] = useState<Loadable<CalendarSnippetsResponse>>({ state: "loading" });
  const [drive, setDrive] = useState<Loadable<DriveSnippetsResponse>>({ state: "loading" });

  // Show the dev state picker only when the URL carries ?dev=1.
  const devMode = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("dev") === "1";
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api.health().then(
      (v) => { if (!cancelled) setHealth({ state: "ok", value: v }); },
      (e) => { if (!cancelled) setHealth(toErr(e)); },
    );
    void api.status().then(
      (v) => { if (!cancelled) setStatus({ state: "ok", value: v }); },
      (e) => { if (!cancelled) setStatus(toErr(e)); },
    );
    void api.google.status().then(
      (v) => {
        if (cancelled) return;
        setGstatus({ state: "ok", value: v });
        if (v.state === "connected") {
          void api.google.gmail().then(
            (r) => { if (!cancelled) setGmail({ state: "ok", value: r }); },
            (e) => { if (!cancelled) setGmail(toErr(e)); },
          );
          void api.google.calendar().then(
            (r) => { if (!cancelled) setCalendar({ state: "ok", value: r }); },
            (e) => { if (!cancelled) setCalendar(toErr(e)); },
          );
          void api.google.drive().then(
            (r) => { if (!cancelled) setDrive({ state: "ok", value: r }); },
            (e) => { if (!cancelled) setDrive(toErr(e)); },
          );
        } else {
          const env = { state: "disconnected" as const, reason: v.reason, timestamp: new Date().toISOString() };
          setGmail({ state: "ok", value: env as GmailSnippetsResponse });
          setCalendar({ state: "ok", value: env as CalendarSnippetsResponse });
          setDrive({ state: "ok", value: env as DriveSnippetsResponse });
        }
      },
      (e) => { if (!cancelled) setGstatus(toErr(e)); },
    );
    return () => { cancelled = true; };
  }, []);

  const backendDown = health.state === "error";
  const personal = status.state === "ok" ? status.value.layers.personal : null;
  const displayName = personal?.displayName ?? "Wasif";
  const requiredMissing = status.state === "ok" ? status.value.missingRequired : [];

  return (
    <main className="waz-home">
      <TopBar
        health={health}
        displayName={displayName}
        requiredMissing={requiredMissing}
        personal={personal?.sources ?? []}
      />

      <ConfigErrorBanner
        status={status}
        personalSources={personal?.sources ?? []}
      />

      <section className="waz-grid" aria-label="Waz command surface">
        {/* Left column — identity + Gmail */}
        <div className="grid-col grid-col-left">
          <IdentityPanel
            displayName={personal?.displayName ?? null}
            primaryEmail={personal?.primaryEmail ?? null}
            googleEmail={
              gstatus.state === "ok" && gstatus.value.state === "connected"
                ? gstatus.value.identity?.email ?? null
                : null
            }
          />
          <Panel
            title="Inbox"
            subtitle="Recent Gmail"
            state={panelStateFromSnippets(gmail, "gmail")}
          >
            <GmailBody data={gmail} />
          </Panel>
        </div>

        {/* Center column — Waz presence + prompt */}
        <div className="grid-col grid-col-center">
          <div className="presence-stack">
            <WazPresence state={wazState} size={260} />
            <ErrorBoundary label="Waz prompt">
              <WazPrompt onStateChange={setWazState} disabled={backendDown} />
            </ErrorBoundary>
            {devMode ? <StatePicker value={wazState} onChange={setWazState} /> : null}
          </div>
        </div>

        {/* Right column — calendar + drive + banking */}
        <div className="grid-col grid-col-right">
          <Panel
            title="Calendar"
            subtitle="Next up"
            state={panelStateFromSnippets(calendar, "calendar")}
          >
            <CalendarBody data={calendar} />
          </Panel>
          <Panel
            title="Drive"
            subtitle="Recent files"
            state={panelStateFromSnippets(drive, "drive")}
          >
            <DriveBody data={drive} />
          </Panel>
          <ErrorBoundary label="Banking">
            <BankingPanel />
          </ErrorBoundary>
        </div>
      </section>

      <footer className="waz-home-foot">
        <span>
          Personal AI mirror for {displayName}. Every external action is
          risk-classified, approval-gated, and audit-logged server-side.
        </span>
        <code className="muted">CLAUDE.md §12 · ADR-0007</code>
      </footer>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Top bar
// ---------------------------------------------------------------------------

function TopBar({
  health,
  displayName,
  requiredMissing,
  personal,
}: {
  health: Loadable<HealthResponse>;
  displayName: string;
  requiredMissing: string[];
  personal: PersonalContextSource[];
}) {
  const healthPill =
    health.state === "loading"
      ? { label: "checking…", cls: "muted" }
      : health.state === "error"
        ? { label: "backend down", cls: "err" }
        : { label: `v${health.value.version} · up ${health.value.uptimeSeconds}s`, cls: "ok" };
  const integrationPill =
    requiredMissing.length === 0
      ? { label: `${personal.length} sources ready`, cls: "ok" }
      : { label: `${requiredMissing.length} integration${requiredMissing.length === 1 ? "" : "s"} missing`, cls: "err" };
  return (
    <header className="waz-top-bar">
      <div className="brand">
        <span className="brand-dot" aria-hidden="true" />
        <span className="brand-name">Waz</span>
        <span className="brand-sub">· {displayName}'s personal AI</span>
      </div>
      <div className="top-pills">
        <span className={`status-pill status-${integrationPill.cls}`} aria-live="polite">
          {integrationPill.label}
        </span>
        <span className={`status-pill status-${healthPill.cls}`} aria-live="polite">
          {healthPill.label}
        </span>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Required-integrations error banner
// ---------------------------------------------------------------------------

function ConfigErrorBanner({
  status,
  personalSources,
}: {
  status: Loadable<StatusResponse>;
  personalSources: PersonalContextSource[];
}) {
  if (status.state === "loading") return null;
  if (status.state === "error") {
    return (
      <div className="config-banner config-banner-err" role="alert">
        <strong>Backend status unreachable.</strong>{" "}
        {status.message}{" "}
        <span className="muted">Check that the backend is running.</span>
      </div>
    );
  }
  if (status.value.requiredIntegrationsReady) return null;

  const broken = personalSources.filter(
    (s) => s.required && s.state !== "ready",
  );
  return (
    <div className="config-banner config-banner-warn" role="alert">
      <div className="config-banner-head">
        <strong>Required personal integrations are not ready.</strong>{" "}
        Waz cannot answer personal questions until these are configured.
      </div>
      <ul className="config-banner-list">
        {broken.map((s) => (
          <li key={s.id}>
            <span className="config-banner-id">{s.label}</span>
            <span className={`config-banner-state state-${s.state}`}>{s.state}</span>
            <span className="config-banner-reason">{s.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

type PanelState = "loading" | "ready" | "disconnected" | "error" | "scope-missing";

function panelStateFromSnippets(
  data: Loadable<{ state: "connected" | "disconnected"; reason?: string }>,
  _surface: string,
): PanelState {
  if (data.state === "loading") return "loading";
  if (data.state === "error") return "error";
  if (data.value.state === "connected") return "ready";
  return "disconnected";
}

function Panel({
  title,
  subtitle,
  state,
  children,
}: {
  title: string;
  subtitle?: string;
  state: PanelState;
  children: React.ReactNode;
}) {
  return (
    <article className={`waz-panel waz-panel-${state}`} aria-label={title}>
      <header className="waz-panel-head">
        <h3>{title}</h3>
        {subtitle ? <span className="waz-panel-sub">{subtitle}</span> : null}
        <span className={`waz-panel-dot waz-panel-dot-${state}`} aria-hidden="true" />
      </header>
      <div className="waz-panel-body">{children}</div>
    </article>
  );
}

function IdentityPanel({
  displayName,
  primaryEmail,
  googleEmail,
}: {
  displayName: string | null;
  primaryEmail: string | null;
  googleEmail: string | null;
}) {
  const ready = Boolean(displayName && primaryEmail);
  return (
    <Panel
      title="Identity"
      subtitle="Wasif-first context"
      state={ready ? "ready" : "error"}
    >
      <dl className="identity-grid">
        <dt>Name</dt>
        <dd>{displayName ?? <span className="error">not configured</span>}</dd>
        <dt>Primary email</dt>
        <dd>
          {primaryEmail ?? <span className="error">not configured</span>}
        </dd>
        <dt>Google account</dt>
        <dd>{googleEmail ?? <span className="muted">not connected</span>}</dd>
      </dl>
    </Panel>
  );
}

function GmailBody({ data }: { data: Loadable<GmailSnippetsResponse> }) {
  if (data.state === "loading") return <Skeleton lines={3} />;
  if (data.state === "error") return <BodyError message={data.message} />;
  if (data.value.state === "disconnected") return <BodyMuted text={data.value.reason} />;
  if (data.value.items.length === 0) return <BodyMuted text="Inbox is empty." />;
  return (
    <ul className="snippet-list" aria-label="Recent Gmail messages">
      {data.value.items.slice(0, 4).map((m) => (
        <li key={m.id} className="snippet-row">
          {m.unread ? <span className="snippet-tag">NEW</span> : null}
          <div className="snippet-main">
            <p className="snippet-primary">{m.fromName || m.fromAddress}</p>
            <p className="snippet-secondary">{m.subject}</p>
          </div>
          <span className="snippet-meta">{formatRelative(m.receivedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

function CalendarBody({ data }: { data: Loadable<CalendarSnippetsResponse> }) {
  if (data.state === "loading") return <Skeleton lines={2} />;
  if (data.state === "error") return <BodyError message={data.message} />;
  if (data.value.state === "disconnected") return <BodyMuted text={data.value.reason} />;
  if (data.value.items.length === 0) return <BodyMuted text="No upcoming events." />;
  return (
    <ul className="snippet-list compact" aria-label="Upcoming calendar events">
      {data.value.items.slice(0, 3).map((e) => (
        <li key={e.id} className="snippet-row">
          <span className="snippet-tag muted">{e.allDay ? "DAY" : "EV"}</span>
          <div className="snippet-main">
            <p className="snippet-primary">{e.summary}</p>
            <p className="snippet-secondary muted">
              {formatEventWindow(e.start, e.allDay)}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function DriveBody({ data }: { data: Loadable<DriveSnippetsResponse> }) {
  if (data.state === "loading") return <Skeleton lines={3} />;
  if (data.state === "error") return <BodyError message={data.message} />;
  if (data.value.state === "disconnected") return <BodyMuted text={data.value.reason} />;
  if (data.value.items.length === 0) return <BodyMuted text="No recent files." />;
  return (
    <ul className="snippet-list" aria-label="Recent Drive files">
      {data.value.items.slice(0, 4).map((f) => (
        <li key={f.id} className="snippet-row">
          <span className="snippet-tag">{shortMime(f.mimeType)}</span>
          <div className="snippet-main">
            <p className="snippet-primary">
              {f.webViewLink ? (
                <a href={f.webViewLink} target="_blank" rel="noreferrer">{f.name}</a>
              ) : (
                f.name
              )}
            </p>
            <p className="snippet-secondary muted">{formatRelative(f.modifiedAt)}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function BodyMuted({ text }: { text: string }) {
  return <p className="muted body-msg">{text}</p>;
}

function BodyError({ message }: { message: string }) {
  return <p className="error body-msg" role="alert">{message}</p>;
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

// ---------------------------------------------------------------------------
// Dev state picker (only shown with ?dev=1)
// ---------------------------------------------------------------------------

const STATES: WazState[] = [
  "idle",
  "thinking",
  "listening",
  "speaking",
  "attention",
  "error",
];

function StatePicker({
  value,
  onChange,
}: {
  value: WazState;
  onChange: (s: WazState) => void;
}) {
  return (
    <fieldset className="state-picker" aria-label="Waz visual state (dev)">
      <legend>dev · state</legend>
      <div className="state-picker-row">
        {STATES.map((s) => (
          <label key={s} className={value === s ? "selected" : undefined}>
            <input
              type="radio"
              name="waz-state"
              value={s}
              checked={value === s}
              onChange={() => onChange(s)}
            />
            <span>{s}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

function formatEventWindow(start: string, allDay: boolean): string {
  if (allDay) return `All day · ${start}`;
  const s = new Date(start);
  if (!Number.isFinite(s.getTime())) return start;
  const day = s.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = s.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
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
