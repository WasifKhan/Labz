import { useEffect, useState } from "react";
import type {
  HealthActivityResponse,
  HealthHeartRateResponse,
  HealthSleepResponse,
  HealthSummaryResponse,
  HealthWorkoutsResponse,
  WorkoutSummary,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

type Tab = "today" | "sleep" | "activity" | "workouts";

/**
 * Health detail panel — opens in the Focus Panel when the operator
 * clicks the Health rail card. Tabs:
 *
 *   - Today:     latest HR, current sleep, today's activity, highlight.
 *   - Sleep:     last night + trailing-week summaries.
 *   - Activity:  steps + active kcal by day.
 *   - Workouts:  recent workouts list.
 *
 * Trend lines render the raw values; the UI never synthesises a
 * diagnosis or medical recommendation.
 */
export function HealthRenderer() {
  const [tab, setTab] = useState<Tab>("today");
  const [summary, setSummary] = useState<Loadable<HealthSummaryResponse>>({
    state: "loading",
  });
  const [sleep, setSleep] = useState<Loadable<HealthSleepResponse>>({
    state: "loading",
  });
  const [heart, setHeart] = useState<Loadable<HealthHeartRateResponse>>({
    state: "loading",
  });
  const [activity, setActivity] = useState<Loadable<HealthActivityResponse>>({
    state: "loading",
  });
  const [workouts, setWorkouts] = useState<Loadable<HealthWorkoutsResponse>>({
    state: "loading",
  });

  useEffect(() => {
    let cancelled = false;
    const load = <T,>(
      fn: () => Promise<T>,
      set: (v: Loadable<T>) => void,
    ) =>
      fn().then(
        (v) => {
          if (!cancelled) set({ state: "ok", value: v });
        },
        (e) => {
          if (cancelled) return;
          const { message, code } = errorMessage(e);
          set({ state: "error", message, code });
        },
      );

    void load(() => api.healthMetrics.summary(), setSummary);
    void load(() => api.healthMetrics.sleep(), setSleep);
    void load(() => api.healthMetrics.heartRate(), setHeart);
    void load(() => api.healthMetrics.activity(), setActivity);
    void load(() => api.healthMetrics.workouts(8), setWorkouts);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <article className="focus-health">
      <header className="focus-health-head">
        <h2>Health</h2>
        <ProviderBadge state={summary} />
      </header>

      <nav className="focus-tabs" role="tablist" aria-label="Health sections">
        <TabButton tab="today" active={tab} onSelect={setTab}>
          Today
        </TabButton>
        <TabButton tab="sleep" active={tab} onSelect={setTab}>
          Sleep
        </TabButton>
        <TabButton tab="activity" active={tab} onSelect={setTab}>
          Activity
        </TabButton>
        <TabButton tab="workouts" active={tab} onSelect={setTab}>
          Workouts
        </TabButton>
      </nav>

      {tab === "today" ? (
        <TodayTab
          summary={summary}
          heart={heart}
          activity={activity}
          sleep={sleep}
        />
      ) : tab === "sleep" ? (
        <SleepTab state={sleep} />
      ) : tab === "activity" ? (
        <ActivityTab state={activity} />
      ) : (
        <WorkoutsTab state={workouts} />
      )}

      <p className="muted focus-health-foot">
        Metrics only — no medical advice or diagnoses. Health data is
        sensitive and is not retained outside this view.
      </p>
    </article>
  );
}

function TabButton({
  tab,
  active,
  onSelect,
  children,
}: {
  tab: Tab;
  active: Tab;
  onSelect: (t: Tab) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active === tab}
      className={`focus-tab ${active === tab ? "active" : ""}`}
      onClick={() => onSelect(tab)}
    >
      {children}
    </button>
  );
}

function ProviderBadge({ state }: { state: Loadable<HealthSummaryResponse> }) {
  if (state.state !== "ok") return null;
  const s = state.value.status;
  if (s.provider === "none") {
    return <span className="rail-module-badge state-not-configured">not set up</span>;
  }
  if (s.provider === "mock") {
    return <span className="rail-module-badge state-mock">mock provider</span>;
  }
  return s.connected ? (
    <span className="rail-module-badge state-ready">{s.displayName}</span>
  ) : (
    <span className="rail-module-badge state-not-connected">{s.displayName} · offline</span>
  );
}

function TodayTab({
  summary,
  heart,
  activity,
  sleep,
}: {
  summary: Loadable<HealthSummaryResponse>;
  heart: Loadable<HealthHeartRateResponse>;
  activity: Loadable<HealthActivityResponse>;
  sleep: Loadable<HealthSleepResponse>;
}) {
  return (
    <div className="focus-health-grid">
      <MetricCard
        title="Heart rate"
        primary={
          heart.state === "ok" && heart.value.metric?.current != null
            ? `${heart.value.metric.current} bpm`
            : "—"
        }
        secondary={
          heart.state === "ok" && heart.value.metric
            ? `rest ${heart.value.metric.restingBpm ?? "—"} · avg ${
                heart.value.metric.averageBpm ?? "—"
              }`
            : ""
        }
      />
      <MetricCard
        title="Sleep"
        primary={
          sleep.state === "ok" && sleep.value.sleep
            ? `${Math.floor(sleep.value.sleep.totalMinutes / 60)}h ${
                sleep.value.sleep.totalMinutes % 60
              }m`
            : "—"
        }
        secondary={
          sleep.state === "ok" && sleep.value.sleep
            ? `score ${sleep.value.sleep.qualityScore ?? "—"}`
            : ""
        }
      />
      <MetricCard
        title="Steps"
        primary={
          activity.state === "ok" && activity.value.activity
            ? activity.value.activity.steps.toLocaleString()
            : "—"
        }
        secondary={
          activity.state === "ok" && activity.value.activity
            ? `${activity.value.activity.activeKcal ?? "—"} kcal · ${(
                (activity.value.activity.distanceMeters ?? 0) / 1000
              ).toFixed(1)} km`
            : ""
        }
      />
      <MetricCard
        title="Highlight"
        primary={
          summary.state === "ok"
            ? summary.value.summary?.highlight ?? "—"
            : "…"
        }
        secondary=""
      />
    </div>
  );
}

function MetricCard({
  title,
  primary,
  secondary,
}: {
  title: string;
  primary: string;
  secondary: string;
}) {
  return (
    <section className="focus-metric">
      <h3>{title}</h3>
      <p className="focus-metric-value">{primary}</p>
      {secondary ? <p className="muted focus-metric-sub">{secondary}</p> : null}
    </section>
  );
}

function SleepTab({ state }: { state: Loadable<HealthSleepResponse> }) {
  if (state.state !== "ok")
    return <p className="muted focus-empty">Loading…</p>;
  const current = state.value.sleep;
  if (!current) return <p className="muted focus-empty">No sleep data.</p>;
  return (
    <div className="focus-health-sleep">
      <section className="focus-card">
        <h3>Last night</h3>
        <dl className="focus-card-grid">
          <dt>Total</dt>
          <dd>
            {Math.floor(current.totalMinutes / 60)}h {current.totalMinutes % 60}m
          </dd>
          <dt>Score</dt>
          <dd>{current.qualityScore ?? "—"}</dd>
          {current.startedAt && current.endedAt ? (
            <>
              <dt>Window</dt>
              <dd>
                {formatTime(current.startedAt)} → {formatTime(current.endedAt)}
              </dd>
            </>
          ) : null}
        </dl>
        {current.stages.length > 0 ? (
          <div className="focus-health-stages">
            {current.stages.map((s) => (
              <div key={s.stage} className={`focus-health-stage stage-${s.stage}`}>
                <span className="focus-health-stage-label">{s.stage}</span>
                <span className="focus-health-stage-value">{s.minutes}m</span>
              </div>
            ))}
          </div>
        ) : null}
      </section>
      {state.value.history.length > 0 ? (
        <section className="focus-card">
          <h3>Past week</h3>
          <ul className="focus-health-history">
            {state.value.history.slice(0, 7).map((s, idx) => (
              <li key={idx}>
                <span>{s.endedAt ? formatDay(s.endedAt) : `Night ${idx + 2}`}</span>
                <span>
                  {Math.floor(s.totalMinutes / 60)}h {s.totalMinutes % 60}m
                </span>
                <span className="muted">score {s.qualityScore ?? "—"}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ActivityTab({
  state,
}: {
  state: Loadable<HealthActivityResponse>;
}) {
  if (state.state !== "ok")
    return <p className="muted focus-empty">Loading…</p>;
  if (state.value.daily.length === 0)
    return <p className="muted focus-empty">No activity data.</p>;
  const max = Math.max(...state.value.daily.map((d) => d.steps), 1);
  return (
    <section className="focus-card">
      <h3>Steps · last 7 days</h3>
      <ul className="focus-health-bars">
        {state.value.daily.slice(0, 7).reverse().map((d) => (
          <li key={d.date}>
            <span className="focus-health-bar">
              <span
                className="focus-health-bar-fill"
                style={{ width: `${Math.round((d.steps / max) * 100)}%` }}
              />
            </span>
            <span className="focus-health-bar-label">
              {d.date.slice(5)} · {d.steps.toLocaleString()}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function WorkoutsTab({ state }: { state: Loadable<HealthWorkoutsResponse> }) {
  if (state.state !== "ok")
    return <p className="muted focus-empty">Loading…</p>;
  if (state.value.workouts.length === 0)
    return <p className="muted focus-empty">No recent workouts.</p>;
  return (
    <ul className="focus-health-workouts">
      {state.value.workouts.map((w: WorkoutSummary) => (
        <li key={w.id}>
          <div className="focus-health-workout-head">
            <span className="kind">{w.kind}</span>
            <time dateTime={w.startedAt}>{formatTime(w.startedAt)}</time>
          </div>
          <div className="focus-health-workout-stats">
            <span>{w.durationMinutes} min</span>
            {w.distanceMeters != null ? (
              <span>{(w.distanceMeters / 1000).toFixed(2)} km</span>
            ) : null}
            {w.averageBpm != null ? <span>{w.averageBpm} bpm</span> : null}
            {w.activeKcal != null ? <span>{w.activeKcal} kcal</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatDay(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}
