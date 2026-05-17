import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ApplicationRecord,
  AvailableJobsResponse,
  CanonicalJob,
  JobApplicationStatus,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { useApplyToJob } from "../../../lib/hooks";
import { useFocus } from "../../focus/context";
import { useCommand } from "../../command/context";

import type { DismissOptions } from "./JobsModule.types";

/**
 * Refresh cadence for the available-jobs feed and the application
 * records list (one shared cycle).
 */
const REFRESH_MS = 30_000;
/** Frequency of poll-during-apply (ms). */
const APPLY_POLL_MS = 1_500;
/** Healthy target eligible-job pool, requested from the backend. */
export const TARGET_JOB_POOL = 10;

/** Per-canonical-job state derived from the durable records list. */
export interface RowState {
  status: JobApplicationStatus;
  /** Server-side progress trail. Empty until the first record load. */
  steps: ApplicationRecord["progressSteps"];
  /** Latest server-visible reason (success copy, failure reason, …). */
  reason: string | null;
}

/**
 * Aggregate state for the Jobs rail. Owns:
 *   - the available-jobs `Loadable<AvailableJobsResponse>` envelope,
 *   - the durable application records list,
 *   - the dismiss-in-flight set and per-row dismiss error map,
 *   - apply orchestration via `useApplyToJob` (the only path; the rail
 *     never calls `api.jobs.applyCanonical` directly),
 *   - the history-trigger handler.
 *
 * Network footprint: byte-equivalent to the pre-split module —
 *   1. one `api.jobs.available(TARGET_JOB_POOL)` per 30s cycle, plus a
 *      background refresh after every dismiss-failure and every
 *      successful apply;
 *   2. one `api.jobs.applicationRecords()` per 30s cycle, plus a
 *      background refresh after a successful apply;
 *   3. an extra 1.5s `applicationRecords()` poll whenever ANY record
 *      sits in `applying` (the apply-in-flight visibility loop);
 *   4. one `api.jobs.dismiss(id, …)` per dismiss confirm;
 *   5. one `api.jobs.createStandingRule(…)` per dismiss-confirm that
 *      ticks the "also future jobs" checkbox.
 * The two refresh effects share a single 30s interval; the apply-poll
 * effect only activates while a record's status === "applying".
 */
export interface JobsRailState {
  state: Loadable<AvailableJobsResponse>;
  rowByCanonical: Map<string, RowState>;
  busyById: ReadonlySet<string>;
  dismissingIds: Set<string>;
  errorByRow: ReadonlyMap<string, string>;
  focus: ReturnType<typeof useFocus>["focus"];
  toggleFocus: ReturnType<typeof useFocus>["toggleFocus"];
  onApply: (job: CanonicalJob) => Promise<void>;
  onDismiss: (job: CanonicalJob, opts: DismissOptions) => Promise<void>;
  openHistory: () => void;
}

/**
 * Combine the apply hook's per-job error map with the dismiss flow's
 * error map into a single record the rail card renders. Dismiss errors
 * take priority on the rare collision (operator clicked Apply, then
 * tried to dismiss the same row — the dismiss failure is the more
 * actionable signal).
 */
function mergeErrors(
  apply: ReadonlyMap<string, string>,
  dismiss: ReadonlyMap<string, string>,
): Map<string, string> {
  const merged = new Map(apply);
  for (const [id, msg] of dismiss) merged.set(id, msg);
  return merged;
}

function mergeRecord(
  prev: ApplicationRecord[],
  incoming: ApplicationRecord,
): ApplicationRecord[] {
  const idx = prev.findIndex((r) => r.canonicalJobId === incoming.canonicalJobId);
  if (idx < 0) return [incoming, ...prev];
  const next = prev.slice();
  next[idx] = incoming;
  return next;
}

export function useJobsRail(): JobsRailState {
  const [state, setState] = useState<Loadable<AvailableJobsResponse>>({
    state: "loading",
  });
  const [records, setRecords] = useState<ApplicationRecord[]>([]);
  const [dismissingIds, setDismissingIds] = useState<Set<string>>(new Set());
  const [dismissErrorByRow, setDismissErrorByRow] = useState<
    Map<string, string>
  >(new Map());
  const { focus, setFocus, toggleFocus } = useFocus();
  const { registerEntries } = useCommand();
  const { applyToJob, busyById, errorById: applyErrorById } = useApplyToJob();

  const reloadAvailable = useCallback(async () => {
    try {
      const v = await api.jobs.available(TARGET_JOB_POOL);
      setState({ state: "ok", value: v });
    } catch (e) {
      const { message, code } = errorMessage(e);
      setState((prev) =>
        prev.state === "ok" ? prev : { state: "error", message, code },
      );
    }
  }, []);

  const reloadRecords = useCallback(async () => {
    try {
      const v = await api.jobs.applicationRecords();
      setRecords(v.records);
    } catch {
      // Records are an enhancement, not a blocker — keep the rail working
      // even if the records endpoint is briefly unhappy.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (cancelled) return;
      void reloadAvailable();
      void reloadRecords();
    };
    load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [reloadAvailable, reloadRecords]);

  const rowByCanonical = useMemo(() => {
    const m = new Map<string, RowState>();
    for (const r of records) {
      m.set(r.canonicalJobId, {
        status: r.status,
        steps: r.progressSteps,
        reason: r.statusReason,
      });
    }
    return m;
  }, [records]);

  const onApply = useCallback(
    async (job: CanonicalJob) => {
      // The shared hook drives the apply call. Importantly it ALSO
      // routes focus to the job's Focus Panel detail view, so the
      // center widget becomes the live application workspace
      // (`ApplicationExecutionView`) — the rail card no longer
      // re-renders the apply step trail inline; it just reflects the
      // terminal status (Applied / Action needed / Failed) once the
      // durable record arrives.
      const record = await applyToJob(job, { openCenterWidget: true });
      if (record) {
        setRecords((prev) => mergeRecord(prev, record));
        // Refresh the available feed in the background so an
        // already-applied row drops out of the list.
        void reloadAvailable();
        void reloadRecords();
      }
    },
    [applyToJob, reloadAvailable, reloadRecords],
  );

  const onDismiss = useCallback(
    async (job: CanonicalJob, opts: DismissOptions) => {
      setDismissingIds((prev) => new Set(prev).add(job.id));
      setDismissErrorByRow((prev) => {
        const next = new Map(prev);
        next.delete(job.id);
        return next;
      });
      // Optimistically drop the row — the dismiss is durable on the
      // backend (ADR-0013) and the next reload restores it on failure.
      setState((prev) =>
        prev.state === "ok"
          ? {
              ...prev,
              value: {
                ...prev.value,
                jobs: prev.value.jobs.filter((j) => j.id !== job.id),
                dismissedCount: prev.value.dismissedCount + 1,
              },
            }
          : prev,
      );
      try {
        // Always create the dismissal first; if the rule create fails
        // we still want the per-row "not interested" recorded. The
        // converse (rule succeeds, dismiss fails) leaves the row
        // visibly suppressed by the rule on the next reload, which is
        // also acceptable. Both calls are low-risk and idempotent.
        await api.jobs.dismiss(job.id, {
          reason: opts.reason ?? null,
        });
        if (opts.addStandingRule && job.company.trim().length > 0) {
          try {
            await api.jobs.createStandingRule({
              kind: "company",
              value: job.company,
              reason: opts.reason ?? null,
            });
          } catch (e) {
            // Surface the rule-create failure on the row, but the
            // dismissal itself has already succeeded — the operator's
            // primary intent ("hide this one") was honored.
            const { message } = errorMessage(e);
            setDismissErrorByRow((prev) =>
              new Map(prev).set(
                job.id,
                `Dismissed, but couldn't add standing rule: ${message}`,
              ),
            );
          }
        }
      } catch (e) {
        const { message } = errorMessage(e);
        setDismissErrorByRow((prev) => new Map(prev).set(job.id, message));
        // Restore the rail row by reloading; never carry a phantom
        // "dismissed locally" state that the backend disagrees with.
        void reloadAvailable();
      } finally {
        setDismissingIds((prev) => {
          const next = new Set(prev);
          next.delete(job.id);
          return next;
        });
      }
    },
    [reloadAvailable],
  );

  const openHistory = useCallback(() => {
    setFocus({ kind: "jobs-history", id: "jobs-history" });
  }, [setFocus]);

  // If any row is `applying`, poll faster than the 30s cadence so the
  // intermediate progress steps update visibly.
  useEffect(() => {
    const anyInFlight = records.some((r) => r.status === "applying");
    if (!anyInFlight) return;
    const id = window.setInterval(() => {
      void reloadRecords();
    }, APPLY_POLL_MS);
    return () => window.clearInterval(id);
  }, [records, reloadRecords]);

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

  const errorByRow = useMemo(
    () => mergeErrors(applyErrorById, dismissErrorByRow),
    [applyErrorById, dismissErrorByRow],
  );

  return {
    state,
    rowByCanonical,
    busyById,
    dismissingIds,
    errorByRow,
    focus,
    toggleFocus,
    onApply,
    onDismiss,
    openHistory,
  };
}
