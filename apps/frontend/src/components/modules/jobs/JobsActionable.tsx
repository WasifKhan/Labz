import type { AvailableJobsResponse, CanonicalJob } from "@waz/contracts";

import { type Loadable } from "../../../lib/api";
import { useFocus } from "../../focus/context";

import { JobsList } from "./JobsList";
import type { DismissOptions } from "./JobsModule.types";
import { TARGET_JOB_POOL, type RowState } from "./useJobsRail";

export interface JobsActionableProps {
  state: Loadable<AvailableJobsResponse>;
  rowByCanonical: Map<string, RowState>;
  focus: ReturnType<typeof useFocus>["focus"];
  toggleFocus: ReturnType<typeof useFocus>["toggleFocus"];
  onApply: (job: CanonicalJob) => void;
  onDismiss: (job: CanonicalJob, opts: DismissOptions) => void;
  busy: ReadonlySet<string>;
  dismissingIds: Set<string>;
  errorByRow: ReadonlyMap<string, string>;
  openHistory: () => void;
}

/**
 * The actionable section of the Jobs rail: loading / error states, the
 * low-result explainer banner, the empty-state with its inline history
 * link, and (when there are jobs) the `JobsList`. Per ADR-0013 the
 * compact rail surfaces only actionable rows; applied / dismissed /
 * needs-review rows live in the persistent history view that the rail
 * header opens (rendered by `JobsHistoryEntry`).
 */
export function JobsActionable({
  state,
  rowByCanonical,
  focus,
  toggleFocus,
  onApply,
  onDismiss,
  busy,
  dismissingIds,
  errorByRow,
  openHistory,
}: JobsActionableProps) {
  if (state.state === "loading") return <p className="muted">Loading…</p>;
  if (state.state === "error")
    return (
      <p className="error" role="alert">
        {state.message}
      </p>
    );

  const dismissedCount = state.value.dismissedCount;
  const appliedCount = state.value.appliedCount;
  const lowResultText = explainLowResult(state.value);

  if (state.value.jobs.length === 0) {
    return (
      <div className="jobs-rail-empty">
        <p className="muted">{lowResultText ?? "No new jobs right now."}</p>
        {appliedCount > 0 || dismissedCount > 0 ? (
          <button
            type="button"
            className="card-action small"
            onClick={openHistory}
          >
            {historyChip(appliedCount, dismissedCount)}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <>
      {lowResultText ? (
        <p className="jobs-rail-low-result muted">{lowResultText}</p>
      ) : null}
      <JobsList
        jobs={state.value.jobs}
        rowByCanonical={rowByCanonical}
        focus={focus}
        toggleFocus={toggleFocus}
        onApply={onApply}
        onDismiss={onDismiss}
        busy={busy}
        dismissingIds={dismissingIds}
        errorByRow={errorByRow}
      />
    </>
  );
}

function explainLowResult(res: AvailableJobsResponse): string | null {
  const target = res.targetMinimumJobs ?? TARGET_JOB_POOL;
  const visible = res.jobs.length;
  if (visible >= target) return null;

  const reasons: string[] = [];
  if (res.appliedCount > 0) {
    reasons.push(`${res.appliedCount} already applied`);
  }
  if (res.dismissedCount > 0) {
    reasons.push(`${res.dismissedCount} dismissed`);
  }
  if (res.standingRuleSuppressedCount > 0) {
    reasons.push(`${res.standingRuleSuppressedCount} hidden by standing rules`);
  }
  const companyCapSuppressedCount = res.companyCapSuppressedCount ?? 0;
  if (companyCapSuppressedCount > 0) {
    reasons.push(`${companyCapSuppressedCount} hidden by the company cap`);
  }
  if (res.rankRejectedCount > 0) {
    reasons.push(`${res.rankRejectedCount} rejected by fit filters`);
  }
  const staleSuppressedCount = res.staleSuppressedCount ?? 0;
  if (staleSuppressedCount > 0) {
    reasons.push(`${staleSuppressedCount} stale postings hidden`);
  }

  const jobWord = visible === 1 ? "job" : "jobs";
  if (reasons.length > 0) {
    return `Showing ${visible} eligible ${jobWord}; ${reasons.join(", ")}.`;
  }
  const postingWord = res.discoveredCount === 1 ? "posting" : "postings";
  return `Showing ${visible} eligible ${jobWord}; configured sources returned ${res.discoveredCount} ${postingWord} this refresh.`;
}

function historyChip(applied: number, dismissed: number): string {
  const bits: string[] = [];
  if (applied > 0) bits.push(`${applied} applied`);
  if (dismissed > 0) bits.push(`${dismissed} dismissed`);
  return bits.length === 0 ? "Open history" : `View history · ${bits.join(" · ")}`;
}
