import { useEffect, useMemo, useState } from "react";
import type {
  GoogleStatusResponse,
  HealthResponse,
  StatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../lib/api";
import { useStartupContext, useWakeupGreeting } from "../../lib/hooks";
import { ErrorBoundary } from "../system";
import { type WazState } from "../presence";
import { GoogleRails, InboxRefreshProvider } from "../integrations";
import { useFocus } from "../focus/context";
import { FocusPanel } from "../focus/FocusPanel";
import { useCommand } from "../command/context";
import { WazHeader } from "../command/WazHeader";
import { JobsModule } from "../modules/jobs/JobsModule";
import { FinanceModule } from "../modules/finance/FinanceModule";
import { PhoneModule } from "../modules/phone/PhoneModule";
import { SocialModule } from "../modules/social/SocialModule";

import { TopBar } from "./TopBar";
import { ConfigErrorBanner } from "./ConfigErrorBanner";
import { GmailBootstrapPrompt } from "./GmailBootstrapPrompt";
import { StartupContextStrip } from "./StartupContextStrip";
import { StatusFooter } from "./StatusFooter";

/**
 * Home layout — the inside of the `WazHome` provider stack.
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
export function HomeLayout() {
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

  // Document-level pointer-down clears the Focus Panel back to wazball
  // whenever the operator left-clicks anywhere that isn't a widget. We
  // attach at the document level (rather than on `<main>`) so the page
  // gutters that sit outside `.waz-home`'s `max-width: 2200px` band
  // (root CLAUDE.md §13) still count as background on ultrawide
  // displays. Capture phase fires before module handlers, so a stray
  // click inside a rail aside's gap area still routes through here.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (!isBackgroundFocusResetTarget(event.target)) return;
      clearFocus();
      clearSessionMessages();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [clearFocus, clearSessionMessages]);

  return (
    <InboxRefreshProvider>
      <main className="waz-home">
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
