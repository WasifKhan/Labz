import { useEffect, useState } from "react";
import type { HealthSummaryResponse } from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { isFocused, useFocus } from "../../focus/context";

const REFRESH_MS = 60_000;

/**
 * Health rail module — compact summary of latest heart rate, sleep,
 * and activity. Click to open the detailed Health view in the Focus
 * Panel.
 *
 * Health data is sensitive (root CLAUDE.md §4). The summary shows
 * coarse values only; the detail view surfaces per-stage sleep
 * breakdown, sample charts, and recent workouts.
 */
export function HealthModule() {
  const [state, setState] = useState<Loadable<HealthSummaryResponse>>({
    state: "loading",
  });
  const { focus, toggleFocus } = useFocus();
  const selection = { kind: "health" as const, id: "labeeb" };
  const active = isFocused(focus, selection);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void api.healthMetrics
        .summary()
        .then(
          (v) => {
            if (!cancelled) setState({ state: "ok", value: v });
          },
          (e) => {
            if (cancelled) return;
            const { message, code } = errorMessage(e);
            setState({ state: "error", message, code });
          },
        );
    };
    load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  return (
    <section
      className={`rail-module rail-module-health${active ? " active" : ""}`}
      aria-label="Health"
    >
      <button
        type="button"
        className="rail-module-head-button"
        onClick={() => toggleFocus(selection)}
        aria-expanded={active}
      >
        <header className="rail-module-head">
          <h3>Health</h3>
          <ProviderPill state={state} />
        </header>
      </button>
      <div className="rail-module-body">
        <Summary state={state} />
      </div>
    </section>
  );
}

function ProviderPill({ state }: { state: Loadable<HealthSummaryResponse> }) {
  if (state.state !== "ok") return null;
  const s = state.value.status;
  if (s.provider === "none") {
    return <span className="rail-module-badge state-not-configured">not set up</span>;
  }
  if (s.provider === "mock") {
    return <span className="rail-module-badge state-mock">mock</span>;
  }
  return s.connected ? (
    <span className="rail-module-badge state-ready">live</span>
  ) : (
    <span className="rail-module-badge state-not-connected">offline</span>
  );
}

function Summary({ state }: { state: Loadable<HealthSummaryResponse> }) {
  if (state.state === "loading") return <p className="muted">Loading…</p>;
  if (state.state === "error")
    return (
      <p className="error" role="alert">
        {state.message}
      </p>
    );
  const status = state.value.status;
  const summary = state.value.summary;
  if (status.provider === "none") {
    return (
      <p className="muted">
        No health provider configured. Set <code>LABZ_HEALTH_PROVIDER</code>{" "}
        in <code>.env</code> to enable.
      </p>
    );
  }
  if (!summary) {
    return <p className="muted">{status.note}</p>;
  }
  return (
    <dl className="rail-module-summary health-summary">
      {summary.heart?.current != null ? (
        <>
          <dt>HR</dt>
          <dd>
            {summary.heart.current} bpm
            {summary.heart.restingBpm != null
              ? ` · rest ${summary.heart.restingBpm}`
              : ""}
          </dd>
        </>
      ) : null}
      {summary.sleep ? (
        <>
          <dt>Sleep</dt>
          <dd>
            {Math.floor(summary.sleep.totalMinutes / 60)}h{" "}
            {summary.sleep.totalMinutes % 60}m
            {summary.sleep.qualityScore != null
              ? ` · score ${summary.sleep.qualityScore}`
              : ""}
          </dd>
        </>
      ) : null}
      {summary.activity ? (
        <>
          <dt>Steps</dt>
          <dd>
            {summary.activity.steps.toLocaleString()}
            {summary.activity.activeKcal != null
              ? ` · ${summary.activity.activeKcal} kcal`
              : ""}
          </dd>
        </>
      ) : null}
      {summary.highlight ? (
        <>
          <dt>Note</dt>
          <dd className="muted">{summary.highlight}</dd>
        </>
      ) : null}
    </dl>
  );
}
