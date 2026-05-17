import { JobsActionable } from "./JobsActionable";
import { JobsHistoryEntry } from "./JobsHistoryEntry";
import { useJobsRail } from "./useJobsRail";

export type { DismissOptions } from "./JobsModule.types";

/**
 * Jobs rail module — compact list of canonical jobs that are still
 * actionable (ADR-0013). Applied jobs and "not interested" dismissals
 * are filtered out server-side and are visible only in the persistent
 * history view, which the rail header opens in the Focus Panel.
 *
 * Each row is a single tap target that opens the rich detail in the
 * Focus Panel; an inline Apply button drives the one-click ADR-0010
 * flow, and an inline X dismisses the row — both stop propagation so
 * a misclick on either control never opens the detail view.
 *
 * The compact widget intentionally does NOT render an "I just acted on
 * this" trailing list of applied/failed/needs-review rows. Those are
 * persistent state and belong in the Jobs history Focus view — keeping
 * them out of the rail is the whole point of this slice.
 *
 * This file is the orchestration shell: it pulls one slice from
 * `useJobsRail` and renders the three sub-components in rail order.
 * The data + side-effect logic lives in `useJobsRail`; the actionable
 * body lives in `JobsActionable` (which composes `JobsList`); the rail
 * header lives in `JobsHistoryEntry`.
 */
export function JobsModule() {
  const rail = useJobsRail();
  return (
    <section className="rail-module rail-module-jobs" aria-label="Jobs">
      <JobsHistoryEntry
        state={rail.state}
        focus={rail.focus}
        openHistory={rail.openHistory}
      />
      <div className="rail-module-body">
        <JobsActionable
          state={rail.state}
          rowByCanonical={rail.rowByCanonical}
          focus={rail.focus}
          toggleFocus={rail.toggleFocus}
          onApply={rail.onApply}
          onDismiss={rail.onDismiss}
          busy={rail.busyById}
          dismissingIds={rail.dismissingIds}
          errorByRow={rail.errorByRow}
          openHistory={rail.openHistory}
        />
      </div>
    </section>
  );
}
