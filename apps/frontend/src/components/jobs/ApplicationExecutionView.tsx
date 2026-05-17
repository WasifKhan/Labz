import type {
  ApplicationProgressStep,
  ApplicationRecord,
  ApplicationStepDetail,
  ApplicationValidationResult,
  JobApplicationStatus,
} from "@waz/contracts";

import { ContentBlock, type StatusLogEntry } from "../content/ContentBlock";

/**
 * Main-widget application execution view (root spec §2).
 *
 * When Wasif clicks Apply, the Focus Panel switches its body from the
 * job-description view to this one. The view is the source of truth
 * for "what is Waz doing right now" — every field the runner would
 * fill, every step it has taken, and the post-submit validation
 * verdict are all on screen.
 *
 * Honesty rules (root `CLAUDE.md` §12 + ADRs 0010, 0017, 0018):
 *
 *   - On the preview-only execution path the "Click submit" step
 *     renders as `skipped`. The live wire-POST (ADR-0017) and
 *     browser-driver (ADR-0018) paths render the actual submit
 *     outcome. We do not animate a fake submit, and we never claim
 *     success without evidence from the validator.
 *   - The validation summary is rendered as `verified` only when the
 *     backend's `validation.outcome === "verified"`. Every other
 *     outcome renders honestly:
 *       - `unverified` → "Submitted but unverified"
 *       - `deferred`   → "Submission staged · verification
 *                        unavailable" (fires whenever the Gmail-
 *                        confirmation channel is unavailable; the
 *                        copy is mode-agnostic by design)
 *       - `failed`     → "Validation failed"
 *       - `unsupported`→ "Validation unavailable"
 *
 * The view re-uses `ContentBlock` (kind: status_log) so the step
 * indicators come from the shared renderer.
 */
export interface ApplicationExecutionViewProps {
  /** Job snapshot shown in the header. */
  jobTitle: string;
  /** Company shown in the header. */
  company: string;
  /** Optional external URL (rendered as "Open original posting"). */
  externalUrl: string | null;
  /** Backend record. The view is read-only on this surface. */
  record: ApplicationRecord;
}

export function ApplicationExecutionView({
  jobTitle,
  company,
  externalUrl,
  record,
}: ApplicationExecutionViewProps) {
  const stateClass = stateClassFor(record.status, record.validation);
  const stateLabel = stateLabelFor(record.status, record.validation);
  const validationLabel = validationCopyFor(record.validation);
  const entries = record.progressSteps.map((s) => toLogEntry(s));

  return (
    <section className="focus-job-exec" aria-label="Application execution">
      <header className="focus-job-exec-head">
        <h3>Application progress</h3>
        <span
          className={`focus-job-exec-state ${stateClass}`}
          data-state={stateClass}
        >
          {stateLabel}
        </span>
      </header>

      <ContentBlock
        kind="entity_card"
        card={{
          title: jobTitle,
          subtitle: company,
          fields: [
            { label: "Application id", value: record.id, mono: true },
            {
              label: "Idempotency key",
              value: record.idempotencyKey,
              mono: true,
            },
            {
              label: "Started",
              value: formatRelative(record.createdAt) || record.createdAt,
            },
            externalUrl
              ? { label: "Posting", value: externalUrl, mono: false }
              : { label: "Posting", value: "No external link available." },
          ],
        }}
      />

      <ContentBlock
        kind="status_log"
        entries={entries}
        ariaLabel="Execution log"
      />

      <RequiredAction record={record} externalUrl={externalUrl} />

      <ValidationSummary
        validation={record.validation}
        statusReason={record.statusReason}
        label={validationLabel}
      />
    </section>
  );
}

function RequiredAction({
  record,
  externalUrl,
}: {
  record: ApplicationRecord;
  externalUrl: string | null;
}) {
  if (
    record.status !== "needs_user_action" &&
    record.status !== "needs_user_review"
  ) {
    return null;
  }
  const blocker = latestUserActionStep(record.progressSteps);
  const selector =
    blocker?.detail?.kind === "browser" ? blocker.detail.selector : undefined;
  const lines = [
    record.statusReason,
    blocker?.note,
    selector ? `Selector: ${selector}` : null,
  ].filter((line): line is string => Boolean(line && line.trim().length > 0));
  const canOpenApplicationPage =
    record.status === "needs_user_action" && externalUrl !== null;
  return (
    <section className="focus-job-exec-action" aria-label="Required action">
      <strong>
        {record.status === "needs_user_action" ? "Action required" : "Review required"}
      </strong>
      {lines.length > 0 ? (
        <ul className="focus-job-exec-validation-lines">
          {lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      ) : null}
      {canOpenApplicationPage ? (
        <>
          <div className="focus-job-exec-action-controls">
            <a
              className="card-action warn"
              href={externalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open application page
            </a>
          </div>
        </>
      ) : null}
    </section>
  );
}

function latestUserActionStep(
  steps: ApplicationProgressStep[],
): ApplicationProgressStep | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!step) continue;
    if (
      step.status === "requires_user_input" ||
      step.stage === "captcha_blocked" ||
      step.stage === "auth_blocked" ||
      step.stage === "needs_review"
    ) {
      return step;
    }
  }
  return null;
}

function ValidationSummary({
  validation,
  statusReason,
  label,
}: {
  validation: ApplicationValidationResult | null;
  statusReason: string | null;
  label: { copy: string; tone: "verified" | "unverified" | "failed" | "neutral" };
}) {
  const lines: string[] = [];
  if (validation) {
    lines.push(validation.reason);
    if (validation.channelsChecked.length > 0) {
      lines.push(`Checked: ${validation.channelsChecked.join(", ")}.`);
    }
    if (validation.evidence) {
      lines.push(
        `Evidence: "${validation.evidence.headline}"` +
          (validation.evidence.observedAt
            ? ` (${formatRelative(validation.evidence.observedAt)})`
            : ""),
      );
    }
  } else if (statusReason) {
    lines.push(statusReason);
  } else {
    lines.push("Validation has not produced a verdict yet.");
  }
  return (
    <section
      className={`focus-job-exec-validation ${label.tone}`}
      aria-label="Validation summary"
    >
      <strong>{label.copy}</strong>
      <ul className="focus-job-exec-validation-lines">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

function toLogEntry(step: ApplicationProgressStep): StatusLogEntry {
  const status = mapStatus(step.status);
  return {
    id: `${step.stage}-${step.at}-${detailKey(step.detail)}`,
    label: step.label,
    status,
    note: step.note,
    at: step.at,
  };
}

function detailKey(detail: ApplicationStepDetail | undefined): string {
  if (!detail) return "no-detail";
  if (detail.kind === "field") return detail.fieldId;
  if (detail.kind === "browser") return detail.eventId;
  return detail.actionId;
}

/**
 * Map the contract's status enum (which has historical synonyms
 * `done`/`active`) onto the ContentBlock's status_log entry enum
 * (passed/running/...). New field-level statuses are passed through.
 */
function mapStatus(
  status: ApplicationProgressStep["status"],
): StatusLogEntry["status"] {
  switch (status) {
    case "done":
    case "passed":
      return "passed";
    case "active":
    case "running":
      return "running";
    case "pending":
      return "pending";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
    case "requires_user_input":
    case "uncertain":
      return "requires_user_input";
  }
}

function stateClassFor(
  status: JobApplicationStatus,
  validation: ApplicationValidationResult | null,
): string {
  if (validation?.outcome === "verified") return "state-applied";
  if (validation?.outcome === "unverified") return "state-unverified";
  if (validation?.outcome === "failed") return "state-failed";
  if (status === "applied") return "state-applied";
  if (status === "applying") return "state-applying";
  if (status === "failed") return "state-failed";
  if (status === "needs_user_review") return "state-needs_user_review";
  if (status === "needs_user_action") return "state-needs_user_review";
  return "state-applied";
}

function stateLabelFor(
  status: JobApplicationStatus,
  validation: ApplicationValidationResult | null,
): string {
  if (validation?.outcome === "verified") return "Verified";
  if (validation?.outcome === "unverified") return "Submitted, unverified";
  if (validation?.outcome === "deferred") return "Verification unavailable";
  if (validation?.outcome === "failed") return "Failed";
  if (validation?.outcome === "unsupported") return "Validation unavailable";
  if (status === "applying") return "Running";
  if (status === "needs_user_review") return "Needs input";
  if (status === "needs_user_action") return "Action required";
  if (status === "failed") return "Failed";
  if (status === "applied") return "Staged";
  return status;
}

function validationCopyFor(validation: ApplicationValidationResult | null): {
  copy: string;
  tone: "verified" | "unverified" | "failed" | "neutral";
} {
  if (!validation) {
    return { copy: "Validation pending", tone: "neutral" };
  }
  switch (validation.outcome) {
    case "verified":
      return { copy: "Confirmation verified ✓", tone: "verified" };
    case "unverified":
      return { copy: "Submitted but unverified", tone: "unverified" };
    case "deferred":
      // `deferred` fires when the Gmail-confirmation validator can't
      // run (Gmail not connected). In preview mode (no live wire
      // POST) the submission really was staged-only; in live mode
      // (ADR-0017/0018) the submission actually went out but no
      // confirmation channel was available to verify it. The neutral
      // copy below works for both — "verification unavailable" is
      // strictly true either way.
      return { copy: "Submission staged · verification unavailable", tone: "neutral" };
    case "failed":
      return { copy: "Validation failed", tone: "failed" };
    case "unsupported":
      return { copy: "Validation unavailable", tone: "neutral" };
  }
}

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const delta = Date.now() - t;
  const abs = Math.abs(delta);
  if (abs < 60_000) return delta >= 0 ? "just now" : "in <1m";
  const m = Math.round(abs / 60_000);
  if (m < 60) return delta >= 0 ? `${m}m ago` : `in ${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return delta >= 0 ? `${h}h ago` : `in ${h}h`;
  const d = Math.round(h / 24);
  return delta >= 0 ? `${d}d ago` : `in ${d}d`;
}
