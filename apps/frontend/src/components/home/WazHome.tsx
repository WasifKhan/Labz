import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  GoogleStatusResponse,
  HealthResponse,
  PersonalContextSource,
  StatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../lib/api";
import {
  ORBIT_SPEED_MAX,
  ORBIT_SPEED_MIN,
  ORBIT_SPEED_STEP,
  WAZBALL_THEMES,
  useAppearance,
} from "../../lib/appearance";
import { useStartupContext } from "../../lib/useStartupContext";
import { useWakeupGreeting } from "../../lib/useWakeupGreeting";
import { ErrorBoundary } from "../ErrorBoundary";
import { WazPresence, type WazState } from "../WazPresence";
import { GoogleRails, InboxRefreshProvider } from "../GoogleWorkspace";
import { FocusProvider, useFocus, isFocused } from "../focus/context";
import { FocusPanel } from "../focus/FocusPanel";
import { CommandProvider, useCommand } from "../command/context";
import { WazHeader } from "../command/WazHeader";
import { JobsModule } from "../modules/JobsModule";
import { FinanceModule } from "../modules/FinanceModule";
import { PhoneModule } from "../modules/PhoneModule";
import { HealthModule } from "../modules/HealthModule";
import { SocialModule } from "../modules/SocialModule";
import { WeatherStatus } from "../WeatherStatus";

/**
 * Waz home — single-screen personal command surface.
 *
 * Layout: a four-row grid (top bar · optional config banner · command
 * center · status footer). The command center itself is a three-column
 * spatial composition — left rail / Focus Panel / right rail — so
 * modules occupy the screen edges and corners instead of stacking
 * vertically. The Focus Panel is the central interaction surface
 * (root CLAUDE.md §13); Waz lives at the top of that column and
 * never leaves.
 *
 * The top bar and status footer use the previously-empty top and
 * bottom strips: brand + identity + live clock at the top, Health +
 * system telemetry at the bottom. There is no body scroll on desktop
 * — rails scroll within their own column, Focus Panel scrolls within
 * itself.
 *
 * Required-integration failures (per ADR-0007) surface as a single
 * named banner under the top bar, not as silently-degraded panels.
 */
export function WazHome() {
  return (
    <FocusProvider>
      <CommandProvider>
        <WazHomeContent />
      </CommandProvider>
    </FocusProvider>
  );
}

function WazHomeContent() {
  const [wazState, setWazState] = useState<WazState>("idle");
  const [health, setHealth] = useState<Loadable<HealthResponse>>({ state: "loading" });
  const [status, setStatus] = useState<Loadable<StatusResponse>>({ state: "loading" });
  const [gstatus, setGstatus] = useState<Loadable<GoogleStatusResponse>>({ state: "loading" });
  const { clearFocus } = useFocus();
  const { clearSessionMessages } = useCommand();

  const devMode = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("dev") === "1";
  }, []);

  useEffect(() => {
    let cancelled = false;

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

  // Persistent-memory startup context (ADR-0021). Fired once on
  // mount; populates the brief "Loading your context…" hint that
  // appears under the wakeup line and is replaced by the regular
  // chat reply slot as soon as the user engages.
  const startup = useStartupContext();

  // Generate the wakeup greeting once on mount. The hook fires its
  // own lightweight app-state fetches (unread mail, next calendar
  // event, available jobs, pending approvals) and races them against
  // an 800ms cap before settling on a template. The greeting is a
  // one-shot — `personal.displayName` loading after mount doesn't
  // change it (the generator falls back to "Wasif" cleanly).
  const greeting = useWakeupGreeting({
    userName: personal?.displayName ?? null,
    appMode: devMode ? "dev" : "prod",
  });

  const handleBackgroundPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      if (!isBackgroundFocusResetTarget(event.target)) return;
      clearFocus();
      clearSessionMessages();
    },
    [clearFocus, clearSessionMessages],
  );

  return (
    <InboxRefreshProvider>
      <main className="waz-home" onPointerDownCapture={handleBackgroundPointerDown}>
          <TopBar
            health={health}
            status={status}
            personal={personal?.sources ?? []}
            displayName={personal?.displayName ?? null}
          />

          <ConfigErrorBanner
            status={status}
            personalSources={personal?.sources ?? []}
          />
          <GmailBootstrapPrompt gstatus={gstatus} />
          <StartupContextStrip state={startup} />

          <section
            className="waz-command-center"
            aria-label="Waz command center"
          >
            {/* Left rail (top-to-bottom): Google (Inbox / Calendar /
                Drive) and Finance. Jobs lives in the right rail. */}
            <aside className="waz-rail waz-rail-left" aria-label="Left rail">
              <ErrorBoundary label="Google module">
                <section
                  className="hud-widget hud-widget-google"
                  aria-label="Google"
                  data-hud-tag="G/01"
                >
                  <header className="hud-widget-head">
                    <h2 className="hud-widget-title">Google</h2>
                    <span className="hud-widget-sub">Inbox · Calendar · Drive</span>
                  </header>
                  <div className="hud-widget-body hud-widget-body-stack">
                    <GoogleRails status={gstatus} />
                  </div>
                </section>
              </ErrorBoundary>
              <ErrorBoundary label="Finance module">
                <FinanceModule />
              </ErrorBoundary>
            </aside>

            {/* Center column: Focus Panel on top, persistent Waz
                header (text + speech command bar) pinned beneath it.
                The Focus Panel is `flex: 1` so it claims the column
                height; the header is `flex: 0 0 auto` so it stays
                fixed at the bottom as opened content fills the
                panel above. There is no "Back to Waz". */}
            <div className="waz-focus" aria-label="Waz workspace">
              <ErrorBoundary label="Focus panel">
                <FocusPanel />
              </ErrorBoundary>
              <ErrorBoundary label="Waz header">
                <WazHeader
                  state={wazState}
                  onStateChange={setWazState}
                  disabled={backendDown}
                  greeting={greeting}
                />
              </ErrorBoundary>
              {devMode ? <StatePicker value={wazState} onChange={setWazState} /> : null}
            </div>

            {/* Right rail (top-to-bottom): Jobs, Phone, Social. */}
            <aside className="waz-rail waz-rail-right" aria-label="Right rail">
              <ErrorBoundary label="Jobs module">
                <JobsModule />
              </ErrorBoundary>
              <ErrorBoundary label="Phone module">
                <PhoneModule />
              </ErrorBoundary>
              <ErrorBoundary label="Social module">
                <SocialModule />
              </ErrorBoundary>
            </aside>
          </section>

          <StatusFooter health={health} status={status} />
      </main>
    </InboxRefreshProvider>
  );
}

const FOCUS_RESET_PROTECTED_SELECTOR = [
  "a",
  "button",
  "details",
  "input",
  "select",
  "summary",
  "textarea",
  "[role='button']",
  "[data-focus-reset-boundary]",
  ".appearance-popover",
  ".config-banner",
  ".focus-panel",
  ".hud-widget",
  ".rail-module",
  ".waz-header",
  ".waz-status-footer",
  ".waz-top-bar",
].join(",");

export function isBackgroundFocusResetTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !target.closest(FOCUS_RESET_PROTECTED_SELECTOR);
}

/**
 * Compact clickable identity entry. Used inside the top bar so the
 * brand corner doubles as a profile target. The full profile —
 * linked accounts, source readiness, identity health — lives in the
 * Focus Panel via the `profile` kind. Per root CLAUDE.md §13 every
 * detail surface goes through the Focus Panel; the chip just exposes
 * a single tap target.
 */
function IdentityEntry({ displayName }: { displayName: string | null }) {
  const { focus, toggleFocus } = useFocus();
  const sel = { kind: "profile" as const, id: "wasif" };
  const active = isFocused(focus, sel);
  return (
    <button
      type="button"
      className={`identity-entry${active ? " identity-entry-active" : ""}`}
      onClick={() => toggleFocus(sel)}
      aria-label={`Open profile for ${displayName ?? "Wasif"}`}
      aria-current={active}
    >
      <span className="identity-entry-dot" aria-hidden="true" />
      <span className="identity-entry-name">{displayName ?? "Wasif"}</span>
      <span className="identity-entry-hint">profile</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Top bar
// ---------------------------------------------------------------------------

function TopBar({
  health,
  status,
  personal,
  displayName,
}: {
  health: Loadable<HealthResponse>;
  status: Loadable<StatusResponse>;
  personal: PersonalContextSource[];
  displayName: string | null;
}) {
  const attention = useMemo(() => {
    if (health.state === "error") {
      return { label: "backend unreachable", level: "err" as const, targetId: null };
    }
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
      targetId: "waz-config-banner",
    };
  }, [health, status, personal]);

  const handleClick = () => {
    if (!attention?.targetId) return;
    const el = document.getElementById(attention.targetId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.setAttribute("tabindex", "-1");
      (el as HTMLElement).focus({ preventScroll: true });
    }
  };

  const systemHealthy = health.state === "ok" && status.state === "ok";
  const systemLabel = health.state === "error"
    ? "offline"
    : status.state === "loading"
      ? "linking…"
      : status.state === "error"
        ? "degraded"
        : "online";
  const systemLevel: "ok" | "warn" | "err" = health.state === "error"
    ? "err"
    : status.state === "error"
      ? "err"
      : systemHealthy
        ? "ok"
        : "warn";

  return (
    <header className="waz-top-bar">
      <div className="waz-top-bar-left">
        <h1 className="brand" aria-label="Waz">
          <WazBrandButton />
        </h1>
      </div>

      <div className="waz-top-bar-center" aria-live="polite">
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

      <div className="waz-top-bar-right">
        <AppearanceControls />
        <span
          className={`sys-pill sys-pill-${systemLevel}`}
          aria-label={`System ${systemLabel}`}
        >
          <span className="sys-pill-dot" aria-hidden="true" />
          <span className="sys-pill-label">{systemLabel}</span>
        </span>
        <LiveClock />
        <WeatherStatus />
        <PeopleEntry />
        <IdentityEntry displayName={displayName} />
      </div>
    </header>
  );
}

export function WazBrandButton({
  onRefresh = reloadCurrentPage,
}: {
  onRefresh?: () => void;
}) {
  return (
    <button
      type="button"
      className="brand-refresh"
      onClick={onRefresh}
      aria-label="Refresh Waz"
      title="Refresh Waz"
    >
      <span className="brand-mark" aria-hidden="true">
        <WazPresence state="idle" size={34} label="WazBall" />
      </span>
      <span className="brand-text">
        <span className="brand-name">Waz</span>
      </span>
    </button>
  );
}

function reloadCurrentPage(): void {
  window.location.reload();
}

/**
 * Compact entry chip for the people-memory roster (ADR-0034). Opens
 * the read-only people view in the Focus Panel. Sits next to
 * IdentityEntry in the top-bar; the roster itself is small and
 * stable so a chip is the right surface — no rail needed.
 */
function PeopleEntry() {
  const { focus, toggleFocus } = useFocus();
  const sel = { kind: "people" as const, id: "roster" };
  const active = isFocused(focus, sel);
  return (
    <button
      type="button"
      className={`identity-entry${active ? " identity-entry-active" : ""}`}
      onClick={() => toggleFocus(sel)}
      aria-label="Open people we know"
      aria-current={active}
    >
      <span className="identity-entry-dot" aria-hidden="true" />
      <span className="identity-entry-name">People</span>
      <span className="identity-entry-hint">roster</span>
    </button>
  );
}

function AppearanceControls() {
  const {
    mode,
    setMode,
    wazBallTheme,
    setWazBallTheme,
    orbitSpeed,
    setOrbitSpeed,
  } = useAppearance();
  const activeTheme = WAZBALL_THEMES.find((theme) => theme.id === wazBallTheme) ?? WAZBALL_THEMES[0]!;
  const handleOrbitSpeedInput = (event: ChangeEvent<HTMLInputElement>) => {
    setOrbitSpeed(Number(event.target.value));
  };
  return (
    <details className="appearance-control">
      <summary
        className="appearance-control-trigger"
        aria-label="Open Waz appearance controls"
      >
        <span
          className="appearance-control-swatch"
          data-wazball-swatch={activeTheme.id}
          aria-hidden="true"
        />
        <span>{mode}</span>
      </summary>
      <div className="appearance-popover" aria-label="Waz appearance">
        <div className="appearance-row">
          <span className="appearance-label">Mode</span>
          <span className="appearance-segment" role="group" aria-label="App mode">
            <button
              type="button"
              className={mode === "dark" ? "selected" : undefined}
              onClick={() => setMode("dark")}
              aria-pressed={mode === "dark"}
            >
              Dark
            </button>
            <button
              type="button"
              className={mode === "light" ? "selected" : undefined}
              onClick={() => setMode("light")}
              aria-pressed={mode === "light"}
            >
              Light
            </button>
          </span>
        </div>

        <div className="appearance-row appearance-row-themes">
          <span className="appearance-label">WazBall</span>
          <span className="appearance-swatches" role="group" aria-label="WazBall theme">
            {WAZBALL_THEMES.map((theme) => (
              <button
                key={theme.id}
                type="button"
                className={theme.id === wazBallTheme ? "selected" : undefined}
                data-wazball-swatch={theme.id}
                onClick={() => setWazBallTheme(theme.id)}
                aria-label={`${theme.label} WazBall`}
                aria-pressed={theme.id === wazBallTheme}
                title={theme.label}
              />
            ))}
          </span>
        </div>

        <div className="appearance-row appearance-row-speed">
          <span className="appearance-label">Orbit</span>
          <button
            type="button"
            className="appearance-speed-button"
            onClick={() => setOrbitSpeed(orbitSpeed - 0.15)}
            aria-label="Slow WazBall orbits"
          >
            -
          </button>
          <input
            type="range"
            min={ORBIT_SPEED_MIN}
            max={ORBIT_SPEED_MAX}
            step={ORBIT_SPEED_STEP}
            value={orbitSpeed}
            onInput={handleOrbitSpeedInput}
            onChange={handleOrbitSpeedInput}
            aria-label="WazBall orbit speed"
          />
          <button
            type="button"
            className="appearance-speed-button"
            onClick={() => setOrbitSpeed(orbitSpeed + 0.15)}
            aria-label="Speed up WazBall orbits"
          >
            +
          </button>
          <span className="appearance-speed-value">{orbitSpeed.toFixed(2)}x</span>
        </div>
      </div>
    </details>
  );
}

/**
 * Tiny ticking clock for the top-right corner. Updates every 30s —
 * cheap, and matches the rest of the dashboard's refresh cadence.
 * Display-only; no timezone or locale opinions beyond the browser's.
 */
function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const day = now.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return (
    <div className="live-clock" aria-label={`${day} ${time}`}>
      <span className="live-clock-day">{day}</span>
      <span className="live-clock-time">{time}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status footer
// ---------------------------------------------------------------------------

/**
 * Bottom command bar — full-width strip docked under the rails.
 * Hosts the compact Health module on the left and a row of system
 * telemetry pills on the right. Replaces the previous center-column
 * bottom strip so the bottom corners of the viewport are filled
 * with meaningful glanceable data instead of empty space.
 */
function StatusFooter({
  health,
  status,
}: {
  health: Loadable<HealthResponse>;
  status: Loadable<StatusResponse>;
}) {
  const personal = status.state === "ok" ? status.value.layers.personal : null;
  const sources = personal?.sources ?? [];
  const readySources = sources.filter((s) => s.state === "ready").length;
  const totalSources = sources.length;
  const backendOk = health.state === "ok";

  return (
    <footer className="waz-status-footer" aria-label="System status">
      <div className="waz-status-footer-health">
        <ErrorBoundary label="Health module">
          <HealthModule />
        </ErrorBoundary>
      </div>
      <div className="waz-status-footer-pills">
        <span
          className={`sys-pill sys-pill-${backendOk ? "ok" : "err"}`}
          title="Backend reachability"
        >
          <span className="sys-pill-dot" aria-hidden="true" />
          <span className="sys-pill-key">Backend</span>
          <span className="sys-pill-val">{backendOk ? "OK" : "down"}</span>
        </span>
        <SourcesPill
          sources={sources}
          readyCount={readySources}
          totalCount={totalSources}
        />
        <span className="sys-pill sys-pill-muted" title="Mode">
          <span className="sys-pill-key">Mode</span>
          <span className="sys-pill-val">single-user · Wasif</span>
        </span>
      </div>
    </footer>
  );
}

/**
 * Sources pill with a hover popover that lists every personal-context
 * source by current state. Keyboard-accessible via :focus-within so
 * tabbing onto the pill opens the same tooltip a hover would.
 */
function SourcesPill({
  sources,
  readyCount,
  totalCount,
}: {
  sources: PersonalContextSource[];
  readyCount: number;
  totalCount: number;
}) {
  const allReady = totalCount > 0 && readyCount === totalCount;
  return (
    <span className="sys-pill-wrap">
      <button
        type="button"
        className={`sys-pill ${allReady ? "sys-pill-ok" : "sys-pill-warn"}`}
        aria-describedby="sources-popover"
        aria-label={`Sources ${totalCount > 0 ? `${readyCount} of ${totalCount} ready` : "none configured"}`}
      >
        <span className="sys-pill-dot" aria-hidden="true" />
        <span className="sys-pill-key">Sources</span>
        <span className="sys-pill-val">
          {totalCount > 0 ? `${readyCount}/${totalCount}` : "—"}
        </span>
      </button>
      <div
        id="sources-popover"
        className="sources-popover"
        role="tooltip"
      >
        <div className="sources-popover-head">
          {totalCount > 0
            ? `${readyCount} of ${totalCount} connected`
            : "No sources configured"}
        </div>
        {sources.length === 0 ? (
          <p className="sources-popover-empty">
            No personal-context sources are configured yet.
          </p>
        ) : (
          <ul className="sources-popover-list">
            {sources.map((s) => (
              <li key={s.id} className={`sources-popover-row state-${s.state}`}>
                <span className="sources-popover-dot" aria-hidden="true" />
                <span className="sources-popover-label">{s.label}</span>
                <span className="sources-popover-state">{s.state}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </span>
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

/**
 * Persistent Gmail-bootstrap prompt (ADR-0018). Renders directly under
 * the top bar whenever Google is configured but not connected. The
 * apply flow's confirmation channel depends on Gmail; with no Gmail
 * the runner returns `unverified` for every apply. Once OAuth lands,
 * the backend persists tokens to `GOOGLE_TOKEN_PATH` so this prompt
 * disappears for subsequent sessions.
 */
function GmailBootstrapPrompt({
  gstatus,
}: {
  gstatus: Loadable<GoogleStatusResponse>;
}) {
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (gstatus.state !== "ok") return;
    const s = gstatus.value.state;
    if (s !== "disconnected" && s !== "error") return;
    let cancelled = false;
    void api.google
      .authUrl()
      .then((v) => {
        if (cancelled) return;
        setAuthUrl(v.url || null);
      })
      .catch((e) => {
        if (cancelled) return;
        setAuthError(errorMessage(e).message);
      });
    return () => {
      cancelled = true;
    };
  }, [gstatus]);

  if (gstatus.state !== "ok") return null;
  const state = gstatus.value.state;
  if (state === "connected") return null;
  if (state === "not-configured") {
    return (
      <div className="config-banner config-banner-warn" role="alert">
        <strong>Gmail is not configured.</strong>{" "}
        Confirmation emails for job applications cannot be verified.
        Set <code>GOOGLE_CLIENT_ID</code> and{" "}
        <code>GOOGLE_CLIENT_SECRET</code> in <code>.env</code>, then
        restart the backend to enable OAuth.
      </div>
    );
  }
  return (
    <div className="config-banner config-banner-warn" role="alert">
      <strong>Connect Gmail to verify application confirmations.</strong>{" "}
      Job applies will run, but Waz cannot confirm a real submission
      until Gmail is connected.{" "}
      {authUrl ? (
        <a className="config-banner-link" href={authUrl}>
          Connect Gmail
        </a>
      ) : authError ? (
        <span className="muted">Couldn't fetch consent URL: {authError}</span>
      ) : (
        <span className="muted">Loading consent URL…</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Startup-context strip (ADR-0021)
// ---------------------------------------------------------------------------

/**
 * Compact strip under the config banners that shows what memory
 * Waz loaded on boot. While the bundle is loading it reads
 * "Loading your context…"; once ready it shows a tight one-liner
 * (e.g. "Loaded 12 memories · 3 recent conversations · 2 truth/diary
 * summaries"). Click to expand into the focus panel later — for now
 * the strip is informational only and self-dismisses when Wasif
 * types or opens any rail item.
 */
function StartupContextStrip({
  state,
}: {
  state: Loadable<import("@waz/contracts").StartupContextResponse>;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  if (state.state === "loading") {
    return (
      <div className="config-banner config-banner-muted" role="status" aria-live="polite">
        <span className="muted">Loading your context…</span>
      </div>
    );
  }
  if (state.state === "error") {
    // Don't shout at the user — startup context is best-effort.
    return null;
  }
  const v = state.value;
  const parts: string[] = [];
  if (v.durableMemory.length > 0) {
    parts.push(`${v.durableMemory.length} memor${v.durableMemory.length === 1 ? "y" : "ies"}`);
  }
  if (v.recentConversations.length > 0) {
    parts.push(
      `${v.recentConversations.length} recent conversation${v.recentConversations.length === 1 ? "" : "s"}`,
    );
  }
  if (v.driveTruth.length > 0) {
    parts.push(
      `${v.driveTruth.length} Drive truth/diary summar${v.driveTruth.length === 1 ? "y" : "ies"}`,
    );
  }
  if (v.openThreads.length > 0) {
    parts.push(`${v.openThreads.length} open thread${v.openThreads.length === 1 ? "" : "s"}`);
  }
  const sourceIssues = (v.sourceReadiness ?? []).filter((s) =>
    [
      "loading",
      "partial",
      "not-configured",
      "not-connected",
      "scope-missing",
      "empty",
      "error",
    ].includes(s.state),
  );
  if (sourceIssues.length > 0) {
    const loading = sourceIssues.some((s) => s.state === "loading");
    parts.push(
      loading
        ? "personal context loading"
        : `${sourceIssues.length} source${sourceIssues.length === 1 ? "" : "s"} need attention`,
    );
  }
  if (parts.length === 0) return null;
  return (
    <div className="config-banner config-banner-muted" role="status" aria-live="polite">
      <span className="muted">Loaded {parts.join(" · ")}.</span>
      <button
        type="button"
        className="config-banner-dismiss"
        aria-label="Dismiss startup context"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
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
