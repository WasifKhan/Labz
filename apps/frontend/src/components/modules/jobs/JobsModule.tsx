import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApplicationRecord,
  AvailableJobsResponse,
  CanonicalJob,
  JobApplicationStatus,
  ScoredCanonicalJob,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { useApplyToJob } from "../../../lib/hooks";
import { isFocused, useFocus } from "../../focus/context";
import { useCommand } from "../../command/context";
import { JobApplyProgress } from "../../jobs/JobApplyProgress";

/** Options collected from the dismiss popover (ADR-0014). */
export interface DismissOptions {
  /** Free-form reason; null when the operator skipped the textarea. */
  reason: string | null;
  /**
   * When true, also create a standing "block all from <company>" rule
   * (ADR-0014). The rule is created with the same reason, if any.
   */
  addStandingRule: boolean;
}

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
 */
const REFRESH_MS = 30_000;
/** Frequency of poll-during-apply (ms). */
const APPLY_POLL_MS = 1_500;
const TARGET_JOB_POOL = 10;

interface RowState {
  status: JobApplicationStatus;
  /** Server-side progress trail. Empty until the first record load. */
  steps: ApplicationRecord["progressSteps"];
  /** Latest server-visible reason (success copy, failure reason, …). */
  reason: string | null;
}

export function JobsModule() {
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

  const headerSel = { kind: "jobs-history" as const, id: "jobs-history" };
  const historyActive = isFocused(focus, headerSel);

  return (
    <section className="rail-module rail-module-jobs" aria-label="Jobs">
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
      <div className="rail-module-body">
        <Body
          state={state}
          rowByCanonical={rowByCanonical}
          focus={focus}
          toggleFocus={toggleFocus}
          onApply={onApply}
          onDismiss={onDismiss}
          busy={busyById}
          dismissingIds={dismissingIds}
          errorByRow={mergeErrors(applyErrorById, dismissErrorByRow)}
          openHistory={openHistory}
        />
      </div>
    </section>
  );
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

interface BodyProps {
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

function Body({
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
}: BodyProps) {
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
      <ul className="rail-module-list jobs-rail-list">
        {state.value.jobs.map((job: ScoredCanonicalJob) => {
          const sel = { kind: "job" as const, id: job.id, payload: job };
          const row = rowByCanonical.get(job.id);
          return (
            <li key={job.id}>
              <JobRailCard
                job={job}
                status={row?.status ?? "available"}
                steps={row?.steps ?? []}
                reason={row?.reason ?? null}
                error={errorByRow.get(job.id) ?? null}
                busy={busy.has(job.id)}
                dismissing={dismissingIds.has(job.id)}
                active={isFocused(focus, sel)}
                onOpen={() => toggleFocus(sel)}
                onApply={() => onApply(job)}
                onDismiss={(opts) => onDismiss(job, opts)}
              />
            </li>
          );
        })}
      </ul>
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

interface JobRailCardProps {
  job: ScoredCanonicalJob;
  status: JobApplicationStatus;
  steps: ApplicationRecord["progressSteps"];
  reason: string | null;
  error: string | null;
  busy: boolean;
  dismissing: boolean;
  active: boolean;
  onOpen: () => void;
  onApply: () => void;
  onDismiss: (opts: DismissOptions) => void;
}

const TIER_LABEL: Record<ScoredCanonicalJob["match"]["tier"], string> = {
  bullseye: "Bullseye",
  strong: "Strong match",
  good: "Good match",
  weak: "Weak match",
  reject: "Rejected",
};

/** Up to N tags fit in the rail card before truncation. */
const RAIL_TAG_LIMIT = 3;

function JobRailCard({
  job,
  status,
  steps,
  reason,
  error,
  busy,
  dismissing,
  active,
  onOpen,
  onApply,
  onDismiss,
}: JobRailCardProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  // The card itself is a button (opens the detail view); the Apply
  // and Dismiss buttons are nested buttons that stop propagation.
  // Browsers don't allow nested <button>s as a literal DOM tree, so
  // the wrapper is a <div role="button"> and we drive Enter/Space
  // ourselves.
  const handleKey = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (ev.target !== ev.currentTarget) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      onOpen();
    }
  };
  // Fixture rows are clearly marked but the provider name is never
  // exposed in the compact UX. The `Sample` chip is the only deviation
  // from the title-row's data-first layout. Real (live) rows have
  // nothing extra in the title — they are real jobs, not source-tagged
  // products of an ATS aggregator.
  const isSample =
    job.sources.length > 0 && job.sources.every((s) => s.fixture);
  return (
    <div
      role="button"
      tabIndex={0}
      className={`jobs-rail-card${active ? " active" : ""} jobs-rail-card-${status}${
        isSample ? " jobs-rail-card-sample" : ""
      }`}
      onClick={onOpen}
      onKeyDown={handleKey}
      aria-current={active}
      aria-label={`${job.title} at ${job.company || "(company unavailable)"}${
        isSample ? " (sample posting)" : ""
      }`}
    >
      <div className="jobs-rail-card-body">
        <div className="jobs-rail-card-title">
          <span className="jobs-rail-card-title-text">{job.title}</span>
          <span
            className={`jobs-rail-card-tier tier-${job.match.tier}`}
            title={job.match.summary}
            aria-label={`Match tier: ${TIER_LABEL[job.match.tier]} (${Math.round(job.match.score)})`}
          >
            {TIER_LABEL[job.match.tier]}
          </span>
          {isSample ? (
            <span
              className="jobs-rail-card-sample-pill"
              title="Bundled sample posting — no live external link"
            >
              Sample
            </span>
          ) : null}
        </div>
        <div className="jobs-rail-card-meta">
          <span className="jobs-rail-card-company">
            {job.company || "Company unavailable"}
          </span>
          {job.location ? (
            <>
              <span className="muted"> · </span>
              <span>{job.location}</span>
            </>
          ) : null}
          {job.compensation ? (
            <>
              <span className="muted"> · </span>
              <span className="jobs-rail-card-comp">
                {job.compensation.display}
              </span>
            </>
          ) : job.match.compensation.confidence ? (
            <>
              <span className="muted"> · </span>
              <span className="jobs-rail-card-comp">
                {formatCompConfidence(job.match.compensation.confidence)}
              </span>
            </>
          ) : null}
          {job.postedAt ? (
            <>
              <span className="muted"> · </span>
              <span>{formatPostedDate(job.postedAt)}</span>
            </>
          ) : null}
          <span className="muted"> · </span>
          <span>{job.primaryProvider}</span>
        </div>
        {job.match.tags.length > 0 ? (
          <div className="jobs-rail-card-tags" aria-label="Match tags">
            {job.match.tags.slice(0, RAIL_TAG_LIMIT).map((t) => (
              <span key={t} className="jobs-rail-card-tag">
                {t}
              </span>
            ))}
            {job.match.tags.length > RAIL_TAG_LIMIT ? (
              <span
                className="jobs-rail-card-tag jobs-rail-card-tag-more"
                title={job.match.tags.slice(RAIL_TAG_LIMIT).join(" · ")}
              >
                +{job.match.tags.length - RAIL_TAG_LIMIT}
              </span>
            ) : null}
          </div>
        ) : null}
        {job.match.summary ? (
          <p className="jobs-rail-card-match-summary muted">
            {job.match.summary}
          </p>
        ) : null}
        {error ? (
          <p className="error body-msg" role="alert">
            {error}
          </p>
        ) : null}
        {status !== "available" ? (
          <JobApplyProgress
            status={status}
            steps={steps}
            reason={reason}
            compact
          />
        ) : null}
      </div>
      <div className="jobs-rail-card-actions">
        <ApplyButton
          status={status}
          busy={busy}
          onApply={(ev) => {
            ev.stopPropagation();
            onApply();
          }}
        />
        <DismissButton
          busy={dismissing}
          active={popoverOpen}
          onClick={(ev) => {
            ev.stopPropagation();
            setPopoverOpen((p) => !p);
          }}
        />
        {popoverOpen ? (
          <DismissPopover
            companyDisplay={job.company || ""}
            busy={dismissing}
            onCancel={() => setPopoverOpen(false)}
            onConfirm={(opts) => {
              setPopoverOpen(false);
              onDismiss(opts);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function formatPostedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Posted date unknown";
  return `Posted ${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  })}`;
}

function formatCompConfidence(confidence: ScoredCanonicalJob["match"]["compensation"]["confidence"]): string {
  switch (confidence) {
    case "explicit_high":
      return "Comp high";
    case "explicit_low":
      return "Comp low";
    case "unknown_but_likely_high":
      return "Comp likely high";
    case "unknown_and_unclear":
      return "Comp unknown";
    case "reject_low":
      return "Comp rejected";
  }
}

function ApplyButton({
  status,
  busy,
  onApply,
}: {
  status: JobApplicationStatus;
  busy: boolean;
  onApply: (ev: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  if (status === "applied") {
    return (
      <button
        type="button"
        className="card-action applied jobs-rail-apply"
        disabled
        aria-label="Applied"
        onClick={(ev) => ev.stopPropagation()}
      >
        ✓ Applied
      </button>
    );
  }
  if (status === "applying") {
    return (
      <button
        type="button"
        className="card-action primary jobs-rail-apply"
        disabled
        aria-busy="true"
        onClick={(ev) => ev.stopPropagation()}
      >
        Applying…
      </button>
    );
  }
  if (status === "needs_user_review") {
    return (
      <button
        type="button"
        className="card-action warn jobs-rail-apply"
        onClick={onApply}
        disabled={busy}
      >
        Retry · review
      </button>
    );
  }
  if (status === "needs_user_action") {
    return (
      <button
        type="button"
        className="card-action warn jobs-rail-apply"
        onClick={onApply}
        disabled={busy}
        title="A CAPTCHA, login wall, or MFA prompt blocked the apply. Resolve it on the posting page, then retry."
      >
        Action needed
      </button>
    );
  }
  if (status === "failed") {
    return (
      <button
        type="button"
        className="card-action err jobs-rail-apply"
        onClick={onApply}
        disabled={busy}
      >
        Retry
      </button>
    );
  }
  return (
    <button
      type="button"
      className="card-action primary jobs-rail-apply"
      onClick={onApply}
      disabled={busy}
      aria-busy={busy}
    >
      {busy ? "Applying…" : "Apply"}
    </button>
  );
}

function DismissButton({
  busy,
  active,
  onClick,
}: {
  busy: boolean;
  active: boolean;
  onClick: (ev: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      className={`jobs-rail-dismiss${active ? " active" : ""}`}
      onClick={onClick}
      disabled={busy}
      aria-label="Not interested — dismiss this job"
      aria-haspopup="dialog"
      aria-expanded={active}
      title="Not interested"
    >
      ×
    </button>
  );
}

/**
 * Inline popover anchored to the × button. Collects the optional
 * dismissal reason and, optionally, a "block all future from this
 * company" flag that creates a standing dismiss rule (ADR-0014).
 *
 * Behaviour:
 *   - Esc closes the popover without dismissing.
 *   - Click outside closes without dismissing.
 *   - Enter inside the textarea (no Shift) submits.
 *   - Stops propagation on every click so the underlying rail card
 *     never opens detail while the popover is in use.
 */
function DismissPopover({
  companyDisplay,
  busy,
  onCancel,
  onConfirm,
}: {
  companyDisplay: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (opts: DismissOptions) => void;
}) {
  const [reason, setReason] = useState("");
  const [addStandingRule, setAddStandingRule] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Autofocus the textarea on mount.
  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  // Esc anywhere on the document closes the popover. Click outside
  // closes too; both leave the underlying job untouched (no dismiss).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onCancel();
      }
    };
    const onDocClick = (ev: MouseEvent) => {
      const node = popoverRef.current;
      if (!node) return;
      if (ev.target instanceof Node && node.contains(ev.target)) return;
      onCancel();
    };
    window.addEventListener("keydown", onKey);
    // mousedown not click — close before the click bubbles into the
    // rail card's onClick handler and re-opens detail.
    window.addEventListener("mousedown", onDocClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDocClick);
    };
  }, [onCancel]);

  const submit = () => {
    const trimmed = reason.trim();
    onConfirm({
      reason: trimmed.length > 0 ? trimmed : null,
      addStandingRule: addStandingRule && companyDisplay.trim().length > 0,
    });
  };

  const companyLabel = companyDisplay.trim().length > 0
    ? companyDisplay.trim()
    : "this company";

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Not interested options"
      className="jobs-rail-dismiss-popover"
      onClick={(ev) => ev.stopPropagation()}
      onMouseDown={(ev) => ev.stopPropagation()}
    >
      <label className="jobs-rail-dismiss-popover-label">
        <span className="muted">Why? (optional)</span>
        <textarea
          ref={textareaRef}
          className="jobs-rail-dismiss-popover-textarea"
          value={reason}
          onChange={(ev) => setReason(ev.target.value.slice(0, 280))}
          onKeyDown={(ev) => {
            if (ev.key === "Enter" && !ev.shiftKey) {
              ev.preventDefault();
              submit();
            }
          }}
          maxLength={280}
          rows={2}
          placeholder="Wrong stack, not remote, …"
        />
      </label>
      {companyDisplay.trim().length > 0 ? (
        <label className="jobs-rail-dismiss-popover-rule">
          <input
            type="checkbox"
            checked={addStandingRule}
            onChange={(ev) => setAddStandingRule(ev.target.checked)}
          />
          <span>Also future jobs from {companyLabel}</span>
        </label>
      ) : null}
      <div className="jobs-rail-dismiss-popover-actions">
        <button
          type="button"
          className="card-action small"
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="button"
          className="card-action small primary"
          onClick={submit}
          disabled={busy}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
