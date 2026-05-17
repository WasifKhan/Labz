import type { AvailableJobsResponse } from "@waz/contracts";

import { type Loadable } from "../../../lib/api";
import { isFocused, useFocus } from "../../focus/context";

export interface JobsHistoryEntryProps {
  state: Loadable<AvailableJobsResponse>;
  focus: ReturnType<typeof useFocus>["focus"];
  openHistory: () => void;
}

/**
 * The rail-module header for Jobs. The header itself is a button that
 * opens the persistent Jobs history view in the Focus Panel
 * (ADR-0013); the trailing count chip shows how many actionable jobs
 * are visible in the compact rail right now.
 *
 * No fetches happen here — every value is read from the
 * `useJobsRail` slice owned by `JobsModule`.
 */
export function JobsHistoryEntry({
  state,
  focus,
  openHistory,
}: JobsHistoryEntryProps) {
  const headerSel = { kind: "jobs-history" as const, id: "jobs-history" };
  const historyActive = isFocused(focus, headerSel);
  return (
    <header className="rail-module-head">
      <button
        type="button"
        className={`rail-module-head-button${historyActive ? " active" : ""}`}
        onClick={openHistory}
        aria-current={historyActive}
        aria-label="Open Jobs history and dismissed list"
      >
        <h3>Jobs</h3>
      </button>
      {state.state === "ok" ? (
        <span className="rail-module-count">
          {state.value.jobs.length} open
        </span>
      ) : null}
    </header>
  );
}
