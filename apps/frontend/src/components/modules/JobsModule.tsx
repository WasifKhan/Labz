import { useEffect, useState } from "react";
import type { AvailableJobsResponse, CanonicalJob } from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../lib/api";
import { isFocused, useFocus } from "../focus/context";
import { useCommand } from "../command/context";

/**
 * Jobs rail module — compact list of currently-open canonical jobs.
 * Already-applied jobs are filtered server-side. Clicking a row
 * dispatches a focus selection so the full posting renders in the
 * Focus Panel (which also has the Apply button).
 *
 * No detail rendering happens here — root CLAUDE.md §13 keeps all
 * detail in the Focus Panel.
 */
const REFRESH_MS = 30_000;

export function JobsModule() {
  const [state, setState] = useState<Loadable<AvailableJobsResponse>>({
    state: "loading",
  });
  const { focus, toggleFocus } = useFocus();
  const { registerEntries } = useCommand();

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void api.jobs
        .available(5)
        .then((v) => {
          if (!cancelled) setState({ state: "ok", value: v });
        })
        .catch((e) => {
          if (cancelled) return;
          const { message, code } = errorMessage(e);
          setState({ state: "error", message, code });
        });
    };
    load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  // Register the visible jobs as `job` entries so commands like
  // "show the job details" or "open the Acme posting" can resolve to
  // a focus selection.
  useEffect(() => {
    if (state.state !== "ok") return;
    return registerEntries(
      "job",
      state.value.jobs.map((j) => ({
        id: j.id,
        label: `${j.title} ${j.company} ${j.location ?? ""}`.trim(),
      })),
    );
  }, [registerEntries, state]);

  return (
    <section className="rail-module" aria-label="Jobs">
      <header className="rail-module-head">
        <h3>Jobs</h3>
        {state.state === "ok" ? (
          <span className="rail-module-count">
            {state.value.jobs.length} open
            {state.value.appliedCount > 0
              ? ` · ${state.value.appliedCount} applied`
              : ""}
          </span>
        ) : null}
      </header>
      <div className="rail-module-body">
        <Body state={state} focus={focus} toggleFocus={toggleFocus} />
      </div>
    </section>
  );
}

function Body({
  state,
  focus,
  toggleFocus,
}: {
  state: Loadable<AvailableJobsResponse>;
  focus: ReturnType<typeof useFocus>["focus"];
  toggleFocus: ReturnType<typeof useFocus>["toggleFocus"];
}) {
  if (state.state === "loading") return <p className="muted">Loading…</p>;
  if (state.state === "error")
    return (
      <p className="error" role="alert">
        {state.message}
      </p>
    );
  if (state.value.jobs.length === 0)
    return (
      <p className="muted">
        Nothing open. Set <code>JOB_BOARDS_LIVE=true</code> with a board
        slug to fetch real public listings.
      </p>
    );
  return (
    <ul className="rail-module-list">
      {state.value.jobs.map((job: CanonicalJob) => {
        const sel = { kind: "job" as const, id: job.id, payload: job };
        return (
          <li key={job.id}>
            <button
              type="button"
              className={`rail-module-item ${
                isFocused(focus, sel) ? "active" : ""
              }`}
              onClick={() => toggleFocus(sel)}
            >
              <span className="rail-module-item-primary">{job.title}</span>
              <span className="rail-module-item-secondary">
                {job.company} · {job.location}
                {job.compensation ? ` · ${job.compensation.display}` : ""}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
