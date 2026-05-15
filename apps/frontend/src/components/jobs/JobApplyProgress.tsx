import type {
  ApplicationProgressStep,
  JobApplicationStatus,
} from "@waz/contracts";

/**
 * Shared progress strip for the apply flow. Renders the same step list
 * in the Jobs rail row and in the Focus Panel's job-detail view so
 * Wasif sees a consistent picture wherever the job currently is. The
 * backend is the source of truth: the `progressSteps` array comes from
 * the durable `ApplicationRecord`, so reloading after a refresh shows
 * the same history (never an animated re-play of a fake flow).
 *
 * Compact mode collapses to a single inline status line for the rail.
 * Non-compact mode renders the full list as a vertical step indicator
 * with status dots — used inside the Focus Panel.
 */
export interface JobApplyProgressProps {
  status: JobApplicationStatus;
  steps: ApplicationProgressStep[];
  /** Set on the latest backend message (failure reason / status note). */
  reason?: string | null;
  /** Inline rail view by default; pass `false` to render the full list. */
  compact?: boolean;
}

export function JobApplyProgress({
  status,
  steps,
  reason,
  compact = true,
}: JobApplyProgressProps) {
  if (status === "available") return null;

  const headline = headlineFor(status, steps);
  if (compact) {
    return (
      <p
        className={`jobs-row-progress jobs-row-progress-${status}`}
        role="status"
      >
        {status === "applying" ? (
          <span className="jobs-row-progress-dot" aria-hidden="true" />
        ) : null}
        <span>{headline}</span>
        {reason && status !== "applied" ? (
          <span className="muted"> · {reason}</span>
        ) : null}
      </p>
    );
  }

  if (steps.length === 0) {
    return (
      <p className={`jobs-row-progress jobs-row-progress-${status}`}>
        {headline}
      </p>
    );
  }
  return (
    <ol className="apply-progress" aria-label="Application progress">
      {steps.map((s) => (
        <li
          key={`${s.stage}-${s.at}`}
          className={`apply-progress-step apply-progress-${s.status}`}
        >
          <span
            className="apply-progress-bullet"
            aria-hidden="true"
            data-status={s.status}
          />
          <div className="apply-progress-body">
            <span className="apply-progress-label">{s.label}</span>
            {s.note ? (
              <span className="apply-progress-note">{s.note}</span>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function headlineFor(
  status: JobApplicationStatus,
  steps: ApplicationProgressStep[],
): string {
  if (status === "applying") {
    const active = steps.find((s) => s.status === "active");
    return active ? `${active.label}…` : "Sending application…";
  }
  if (status === "applied") return "Application submitted";
  if (status === "needs_user_review") return "Needs review";
  if (status === "needs_user_action") return "Action required";
  if (status === "failed") return "Application failed";
  if (status === "skipped_duplicate") return "Already applied";
  return status;
}
