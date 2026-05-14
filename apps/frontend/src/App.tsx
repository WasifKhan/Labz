import { useEffect, useMemo, useState } from "react";
import type {
  GoogleStatusResponse,
  HealthResponse,
  PersonalContextSource,
  StatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "./lib/api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { type WazState } from "./components/WazPresence";
import { GoogleRails } from "./components/GoogleWorkspace";
import { FocusProvider } from "./components/focus/context";
import { FocusPanel } from "./components/focus/FocusPanel";
import { JobsModule } from "./components/modules/JobsModule";
import { FinanceModule } from "./components/modules/FinanceModule";
import { ApprovalsModule } from "./components/modules/ApprovalsModule";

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

  // Show the dev state picker only when the URL carries ?dev=1.
  const devMode = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("dev") === "1";
  }, []);

  useEffect(() => {
    let cancelled = false;

    // Refetch health + status so a backend that goes down AFTER load
    // surfaces in the attention pill without a manual refresh.
    // Google sub-snippets are intentionally fetched only on the initial
    // pass to keep poll traffic to the two cheap endpoints.
    const refreshCore = () => {
      void api.health().then(
        (v) => { if (!cancelled) setHealth({ state: "ok", value: v }); },
        (e) => { if (!cancelled) setHealth(toErr(e)); },
      );
      void api.status().then(
        (v) => { if (!cancelled) setStatus({ state: "ok", value: v }); },
        (e) => { if (!cancelled) setStatus(toErr(e)); },
      );
    };

    refreshCore();
    void api.google.status().then(
      (v) => { if (!cancelled) setGstatus({ state: "ok", value: v }); },
      (e) => { if (!cancelled) setGstatus(toErr(e)); },
    );

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      refreshCore();
    }, 30_000);

    const onFocus = () => { refreshCore(); };
    window.addEventListener("focus", onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const backendDown = health.state === "error";
  const personal = status.state === "ok" ? status.value.layers.personal : null;

  return (
    <FocusProvider>
      <main className="waz-home">
        <TopBar
          health={health}
          status={status}
          personal={personal?.sources ?? []}
        />

        <ConfigErrorBanner
          status={status}
          personalSources={personal?.sources ?? []}
        />

        <section
          className="waz-command-center"
          aria-label="Waz command center"
        >
          {/* Left rail — Google module (Gmail / Calendar / Drive).
              The Identity / Connected-accounts summary sits at the
              top as a compact strip. Add more rail modules below as
              Waz grows; the rail itself scrolls inside this column
              when overflow occurs (root CLAUDE.md §13). */}
          <aside className="waz-rail waz-rail-left" aria-label="Left rail">
            <IdentityStrip
              displayName={personal?.displayName ?? null}
              primaryEmail={personal?.primaryEmail ?? null}
              googleEmail={
                gstatus.state === "ok" && gstatus.value.state === "connected"
                  ? gstatus.value.identity?.email ?? null
                  : null
              }
            />
            <ErrorBoundary label="Google module">
              <GoogleRails status={gstatus} />
            </ErrorBoundary>
          </aside>

          {/* Center — Focus Panel. Idle state shows Waz presence +
              chat. Selecting any rail item replaces it with that
              item's renderer. Generic — not Google-specific. */}
          <div className="waz-focus" aria-label="Focus panel column">
            <ErrorBoundary label="Focus panel">
              <FocusPanel
                idle={{
                  wazState,
                  onWazStateChange: setWazState,
                  backendDown,
                  dev: devMode ? (
                    <StatePicker value={wazState} onChange={setWazState} />
                  ) : null,
                }}
              />
            </ErrorBoundary>
          </div>

          {/* Right rail — personal-data modules. Jobs / Finance /
              Approvals today; workout, notifications, phone, and
              other modules slot in here next. Each is a compact
              rail panel that dispatches focus on click. */}
          <aside className="waz-rail waz-rail-right" aria-label="Right rail">
            <ErrorBoundary label="Jobs module">
              <JobsModule />
            </ErrorBoundary>
            <ErrorBoundary label="Finance module">
              <FinanceModule />
            </ErrorBoundary>
            <ApprovalsModule />
          </aside>
        </section>
      </main>
    </FocusProvider>
  );
}

/**
 * Compact identity strip that sits at the top of the left rail.
 * Replaces the older full IdentityPanel — the same data, in a single
 * row, so the rail can carry the Google module below it without
 * needing a third column.
 */
function IdentityStrip({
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
    <section className="rail-module rail-module-identity" aria-label="Identity">
      <header className="rail-module-head">
        <h3>{displayName ?? "Waz"}</h3>
      </header>
      <div className="rail-module-body">
        <dl className="identity-strip">
          <dt>Email</dt>
          <dd>{primaryEmail ?? <span className="error">not configured</span>}</dd>
          <dt>Google</dt>
          <dd>
            {googleEmail ?? <span className="muted">not connected</span>}
          </dd>
        </dl>
        {!ready ? (
          <p className="muted">
            See banner above — required identity is missing.
          </p>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Top bar
// ---------------------------------------------------------------------------

/**
 * Collapsed header: brand mark only by default. When the backend is
 * unreachable, or any required source is in a failure state, surface
 * a single compact attention pill that scrolls to the relevant card.
 *
 * Healthy state renders no pill at all — the per-card status dots are
 * the canonical readiness indicator.
 */
function TopBar({
  health,
  status,
  personal,
}: {
  health: Loadable<HealthResponse>;
  status: Loadable<StatusResponse>;
  personal: PersonalContextSource[];
}) {
  const attention = useMemo(() => {
    if (health.state === "error") {
      return { label: "backend unreachable", level: "err" as const, targetId: null };
    }
    // While either probe is loading, suppress the pill — we don't want
    // a transient amber flicker on a clean boot.
    if (status.state !== "ok") return null;
    const broken = personal.filter(
      (s) => s.required && s.state !== "ready",
    );
    if (broken.length === 0) return null;
    const anyHardError = broken.some(
      (s) => s.state === "not-configured" || s.state === "error",
    );
    return {
      label: `${broken.length} source${broken.length === 1 ? "" : "s"} need${broken.length === 1 ? "s" : ""} attention`,
      level: anyHardError ? ("err" as const) : ("warn" as const),
      // Anchor: the existing config banner renders directly below the
      // header when there's a broken required source, so we scroll the
      // whole page to top — banner and details are right there.
      targetId: "waz-config-banner",
    };
  }, [health, status, personal]);

  const handleClick = () => {
    if (!attention?.targetId) return;
    const el = document.getElementById(attention.targetId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      // Move focus to the banner so screen readers / keyboard users land there.
      el.setAttribute("tabindex", "-1");
      (el as HTMLElement).focus({ preventScroll: true });
    }
  };

  return (
    <header className="waz-top-bar">
      <h1 className="brand" aria-label="Waz — personal AI">
        <span className="brand-dot" aria-hidden="true" />
        <span className="brand-name">Waz</span>
      </h1>
      <div className="top-pills" aria-live="polite">
        {attention ? (
          attention.targetId ? (
            <button
              type="button"
              className={`status-pill status-${attention.level} status-pill-action`}
              onClick={handleClick}
            >
              {attention.label}
            </button>
          ) : (
            <span className={`status-pill status-${attention.level}`}>
              {attention.label}
            </span>
          )
        ) : null}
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
      <div id="waz-config-banner" className="config-banner config-banner-err" role="alert">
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
    <div id="waz-config-banner" className="config-banner config-banner-warn" role="alert">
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
