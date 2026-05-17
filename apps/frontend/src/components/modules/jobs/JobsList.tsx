import { useEffect, useRef, useState } from "react";
import type {
  ApplicationRecord,
  CanonicalJob,
  JobApplicationStatus,
  ScoredCanonicalJob,
} from "@waz/contracts";

import { isFocused, useFocus } from "../../focus/context";
import { JobApplyProgress } from "../../jobs/JobApplyProgress";

import type { DismissOptions } from "./JobsModule.types";
import type { RowState } from "./useJobsRail";

/** Up to N tags fit in the rail card before truncation. */
const RAIL_TAG_LIMIT = 3;

const TIER_LABEL: Record<ScoredCanonicalJob["match"]["tier"], string> = {
  bullseye: "Bullseye",
  strong: "Strong match",
  good: "Good match",
  weak: "Weak match",
  reject: "Rejected",
};

export interface JobsListProps {
  jobs: ScoredCanonicalJob[];
  rowByCanonical: Map<string, RowState>;
  focus: ReturnType<typeof useFocus>["focus"];
  toggleFocus: ReturnType<typeof useFocus>["toggleFocus"];
  onApply: (job: CanonicalJob) => void;
  onDismiss: (job: CanonicalJob, opts: DismissOptions) => void;
  busy: ReadonlySet<string>;
  dismissingIds: Set<string>;
  errorByRow: ReadonlyMap<string, string>;
}

/**
 * The actionable list of jobs in the compact Jobs rail. Each row is a
 * single tap target that opens the rich detail in the Focus Panel; an
 * inline Apply button drives the one-click ADR-0010 flow, and an
 * inline X dismisses the row (ADR-0013) — both stop propagation so a
 * misclick on either control never opens the detail view.
 */
export function JobsList({
  jobs,
  rowByCanonical,
  focus,
  toggleFocus,
  onApply,
  onDismiss,
  busy,
  dismissingIds,
  errorByRow,
}: JobsListProps) {
  return (
    <ul className="rail-module-list jobs-rail-list">
      {jobs.map((job) => {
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
  );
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

function formatCompConfidence(
  confidence: ScoredCanonicalJob["match"]["compensation"]["confidence"],
): string {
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
