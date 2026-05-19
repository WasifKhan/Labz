import {
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
} from "react";
import type {
  HealthResponse,
  PersonalContextSource,
  StatusResponse,
} from "@labz/contracts";

import { type Loadable } from "../../lib/api";
import {
  ORBIT_SPEED_MAX,
  ORBIT_SPEED_MIN,
  ORBIT_SPEED_STEP,
  LABZBALL_THEMES,
  useAppearance,
} from "../../lib/appearance";
import { LabzPresence, WeatherStatus } from "../presence";
import { useFocus, isFocused } from "../focus/context";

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
  const sel = { kind: "profile" as const, id: "labeeb" };
  const active = isFocused(focus, sel);
  return (
    <button
      type="button"
      className={`identity-entry${active ? " identity-entry-active" : ""}`}
      onClick={() => toggleFocus(sel)}
      aria-label={`Open profile for ${displayName ?? "Labeeb"}`}
      aria-current={active}
    >
      <span className="identity-entry-dot" aria-hidden="true" />
      <span className="identity-entry-name">{displayName ?? "Labeeb"}</span>
      <span className="identity-entry-hint">profile</span>
    </button>
  );
}

export function TopBar({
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
      targetId: "labz-config-banner",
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
    <header className="labz-top-bar">
      <div className="labz-top-bar-left">
        <h1 className="brand" aria-label="Labz">
          <LabzBrandButton />
        </h1>
      </div>

      <div className="labz-top-bar-center" aria-live="polite">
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

      <div className="labz-top-bar-right">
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
        <IdentityEntry displayName={displayName} />
      </div>
    </header>
  );
}

export function LabzBrandButton({
  onRefresh = reloadCurrentPage,
}: {
  onRefresh?: () => void;
}) {
  return (
    <button
      type="button"
      className="brand-refresh"
      onClick={onRefresh}
      aria-label="Refresh Labz"
      title="Refresh Labz"
    >
      <span className="brand-mark" aria-hidden="true">
        <LabzPresence state="idle" size={34} label="LabzBall" />
      </span>
      <span className="brand-text">
        <span className="brand-name">Labz</span>
      </span>
    </button>
  );
}

function reloadCurrentPage(): void {
  window.location.reload();
}

function AppearanceControls() {
  const {
    mode,
    setMode,
    labzBallTheme,
    setLabzBallTheme,
    orbitSpeed,
    setOrbitSpeed,
  } = useAppearance();
  const activeTheme = LABZBALL_THEMES.find((theme) => theme.id === labzBallTheme) ?? LABZBALL_THEMES[0]!;
  const handleOrbitSpeedInput = (event: ChangeEvent<HTMLInputElement>) => {
    setOrbitSpeed(Number(event.target.value));
  };
  return (
    <details className="appearance-control">
      <summary
        className="appearance-control-trigger"
        aria-label="Open Labz appearance controls"
      >
        <span
          className="appearance-control-swatch"
          data-labzball-swatch={activeTheme.id}
          aria-hidden="true"
        />
        <span>{mode}</span>
      </summary>
      <div className="appearance-popover" aria-label="Labz appearance">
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
          <span className="appearance-label">LabzBall</span>
          <span className="appearance-swatches" role="group" aria-label="LabzBall theme">
            {LABZBALL_THEMES.map((theme) => (
              <button
                key={theme.id}
                type="button"
                className={theme.id === labzBallTheme ? "selected" : undefined}
                data-labzball-swatch={theme.id}
                onClick={() => setLabzBallTheme(theme.id)}
                aria-label={`${theme.label} LabzBall`}
                aria-pressed={theme.id === labzBallTheme}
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
            aria-label="Slow LabzBall orbits"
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
            aria-label="LabzBall orbit speed"
          />
          <button
            type="button"
            className="appearance-speed-button"
            onClick={() => setOrbitSpeed(orbitSpeed + 0.15)}
            aria-label="Speed up LabzBall orbits"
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
