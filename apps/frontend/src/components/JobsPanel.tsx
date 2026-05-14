import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ApplicationRecord,
  AvailableJobsResponse,
  CanonicalJob,
  JobApplicationStatus,
  JobProviderId,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../lib/api";

/**
 * Jobs feed — single scrollable list of canonical (cross-board-
 * deduplicated) job rows. Already-applied jobs are filtered out
 * server-side; the panel never shows the same posting twice even
 * when it appears on multiple boards.
 *
 * Per-row state machine (ADR-0010, one-click):
 *   default → applying (request in flight) → applied
 *                                          → needs_user_review
 *                                          → failed
 *
 * There is no operator-facing confirm step. Per ADR-0010 the apply
 * action class is low-risk and no approval is issued — the backend
 * drives the durable record straight to `applied` (with the §12
 * deferral on the real third-party POST persisted as the row's
 * statusReason).
 *
 * The Apply click is idempotent: the backend's `UNIQUE` constraint
 * on canonical_job_id collapses duplicate clicks to a single row.
 * The frontend tracks an in-flight set to dim the button visually.
 */

const PROVIDER_LABEL: Record<JobProviderId, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
};

const REFRESH_MS = 30_000;

interface RowStatus {
  status: JobApplicationStatus;
  reason: string | null;
  approvalId: string | null;
  recordId: string | null;
}

type AvailableState =
  | { state: "loading" }
  | { state: "ok"; value: AvailableJobsResponse }
  | { state: "error"; message: string; code?: string };

type RecordsState =
  | { state: "loading" }
  | { state: "ok"; value: ApplicationRecord[] }
  | { state: "error"; message: string; code?: string };

export function JobsPanel() {
  const [available, setAvailable] = useState<AvailableState>({ state: "loading" });
  const [records, setRecords] = useState<RecordsState>({ state: "loading" });
  /** Canonical-job-id → most recent row status (mirrors records + local clicks). */
  const [rowStatus, setRowStatus] = useState<Map<string, RowStatus>>(new Map());
  /** Per-row click-in-flight set. */
  const [busy, setBusy] = useState<Set<string>>(new Set());
  /** Per-row error message (transient, cleared on retry). */
  const [errorByRow, setErrorByRow] = useState<Map<string, string>>(new Map());

  const refresh = useCallback(async () => {
    try {
      const [avail, recs] = await Promise.all([
        api.jobs.available(5),
        api.jobs.applicationRecords(),
      ]);
      setAvailable({ state: "ok", value: avail });
      setRecords({ state: "ok", value: recs.records });
      setRowStatus(buildStatusMap(recs.records));
    } catch (e) {
      const { message, code } = errorMessage(e);
      setAvailable((prev) =>
        prev.state === "ok" ? prev : { state: "error", message, code },
      );
      setRecords((prev) =>
        prev.state === "ok" ? prev : { state: "error", message, code },
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [refresh]);

  const onApply = useCallback(
    async (job: CanonicalJob) => {
      const idempKey = `apply:${job.id}`;
      // Optimistic local transition: button immediately shows
      // "Applying…" while the request is in flight. ADR-0010 means
      // the network round-trip is the whole flow — no inbox round-
      // trip, no second click.
      setRowStatus((prev) => {
        const next = new Map(prev);
        next.set(job.id, {
          status: "applying",
          reason: null,
          approvalId: null,
          recordId: null,
        });
        return next;
      });
      setBusy((prev) => new Set(prev).add(job.id));
      setErrorByRow((prev) => {
        const next = new Map(prev);
        next.delete(job.id);
        return next;
      });
      try {
        const res = await api.jobs.applyCanonical(job.id, {
          idempotencyKey: idempKey,
        });
        applyResultToState(res.record, setRowStatus);
        if (
          res.record.status === "applied" ||
          res.record.status === "needs_user_review"
        ) {
          void refresh();
        }
      } catch (e) {
        const { message } = errorMessage(e);
        setErrorByRow((prev) => new Map(prev).set(job.id, message));
        // Roll the optimistic transition back so the user can retry.
        setRowStatus((prev) => {
          const next = new Map(prev);
          next.delete(job.id);
          return next;
        });
      } finally {
        setBusy((prev) => {
          const next = new Set(prev);
          next.delete(job.id);
          return next;
        });
      }
    },
    [refresh],
  );

  const headerCopy = useMemo(() => {
    if (available.state !== "ok") return null;
    const { jobs, discoveredCount, appliedCount } = available.value;
    return `${jobs.length} open · ${discoveredCount} discovered · ${appliedCount} hidden (already applied)`;
  }, [available]);

  return (
    <section className="jobs-feed-panel" aria-label="Jobs feed">
      <header className="jobs-feed-head">
        <h2>Jobs for Wasif</h2>
        <p className="muted">
          One-click apply, cross-board deduplicated. Per{" "}
          <a href="https://github.com/wasif/Waz/blob/main/docs/adr/0010-one-click-job-apply.md" target="_blank" rel="noreferrer">
            ADR-0010
          </a>{" "}
          the apply action is low-risk — no confirm step. The actual
          third-party POST stays code-level §12-deferred until a per-
          provider ADR authorizes a specific pairing. Apply clicks still
          produce a durable, audit-logged record and never run twice for
          the same posting.
        </p>
        {headerCopy ? <p className="jobs-feed-meta muted">{headerCopy}</p> : null}
      </header>
      <JobsFeedBody
        state={available}
        recordsState={records}
        rowStatus={rowStatus}
        busy={busy}
        errorByRow={errorByRow}
        onApply={onApply}
      />
    </section>
  );
}

function buildStatusMap(records: ApplicationRecord[]): Map<string, RowStatus> {
  const out = new Map<string, RowStatus>();
  for (const r of records) {
    out.set(r.canonicalJobId, {
      status: r.status,
      reason: r.statusReason,
      approvalId: r.approvalId,
      recordId: r.id,
    });
  }
  return out;
}

function applyResultToState(
  record: ApplicationRecord,
  setRowStatus: React.Dispatch<React.SetStateAction<Map<string, RowStatus>>>,
) {
  setRowStatus((prev) => {
    const next = new Map(prev);
    next.set(record.canonicalJobId, {
      status: record.status,
      reason: record.statusReason,
      approvalId: record.approvalId,
      recordId: record.id,
    });
    return next;
  });
}

interface JobsFeedBodyProps {
  state: AvailableState;
  recordsState: RecordsState;
  rowStatus: Map<string, RowStatus>;
  busy: Set<string>;
  errorByRow: Map<string, string>;
  onApply: (job: CanonicalJob) => void;
}

function JobsFeedBody(props: JobsFeedBodyProps) {
  if (props.state.state === "loading") {
    return <p className="muted body-msg">Loading jobs…</p>;
  }
  if (props.state.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        Failed to load jobs: {props.state.message}
      </p>
    );
  }
  const { jobs, providers } = props.state.value;
  // Show the rows from records that aren't in the available list (the
  // applied/needs_review/applying ones) below the open list as a small
  // history strip. Available stays the focal list.
  const appliedHistory = applicationHistory(props.recordsState);
  if (jobs.length === 0 && appliedHistory.length === 0) {
    return (
      <div className="jobs-feed-empty">
        <p className="muted">
          No jobs in the canonical feed yet. The boards are likely in
          fixture mode — set <code>JOB_BOARDS_LIVE=true</code> with a
          board slug to fetch real public listings.
        </p>
        <ProviderBadges providers={providers} />
      </div>
    );
  }
  return (
    <>
      <ProviderBadges providers={providers} />
      <ul className="jobs-feed-list" aria-label="Open jobs">
        {jobs.map((job) => (
          <JobRow
            key={job.id}
            job={job}
            row={props.rowStatus.get(job.id) ?? null}
            busy={props.busy.has(job.id)}
            error={props.errorByRow.get(job.id) ?? null}
            onApply={props.onApply}
          />
        ))}
      </ul>
      {appliedHistory.length > 0 ? (
        <details className="jobs-feed-history">
          <summary>
            {appliedHistory.length} application{appliedHistory.length === 1 ? "" : "s"} on file
          </summary>
          <ul className="jobs-feed-list jobs-feed-list-history">
            {appliedHistory.map((rec) => (
              <JobRow
                key={rec.canonicalJobId}
                job={rec.canonicalJob}
                row={{
                  status: rec.status,
                  reason: rec.statusReason,
                  approvalId: rec.approvalId,
                  recordId: rec.id,
                }}
                busy={props.busy.has(rec.canonicalJobId)}
                error={props.errorByRow.get(rec.canonicalJobId) ?? null}
                onApply={props.onApply}
              />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function applicationHistory(state: RecordsState): ApplicationRecord[] {
  if (state.state !== "ok") return [];
  return state.value;
}

interface JobRowProps {
  job: CanonicalJob;
  row: RowStatus | null;
  busy: boolean;
  error: string | null;
  onApply: (job: CanonicalJob) => void;
}

function JobRow({ job, row, busy, error, onApply }: JobRowProps) {
  const status: JobApplicationStatus = row?.status ?? "available";
  return (
    <li className={`jobs-row jobs-row-${status}`}>
      <div className="jobs-row-main">
        <h3 className="jobs-row-title">
          <a href={job.primaryUrl} target="_blank" rel="noopener noreferrer">
            {job.title}
          </a>
        </h3>
        <p className="jobs-row-meta">
          <span className="jobs-row-company">{job.company}</span>
          <span className="muted"> · </span>
          <span>{job.location}</span>
          {job.compensation ? (
            <>
              <span className="muted"> · </span>
              <span className="jobs-row-comp">{job.compensation.display}</span>
            </>
          ) : null}
          {job.employmentType ? (
            <>
              <span className="muted"> · </span>
              <span>{job.employmentType}</span>
            </>
          ) : null}
        </p>
        <p className="jobs-row-summary">{job.summary}</p>
        <div className="jobs-row-tags">
          {job.sources.map((s) => (
            <span key={`${s.provider}:${s.externalId}`} className="jobs-row-tag">
              {PROVIDER_LABEL[s.provider]}
              {s.fixture ? " · fixture" : ""}
            </span>
          ))}
          {job.remote ? <span className="jobs-row-tag remote">Remote</span> : null}
        </div>
        {error ? (
          <p className="error body-msg" role="alert">
            {error}
          </p>
        ) : null}
        {row?.reason && status !== "available" ? (
          <p className={statusReasonClass(status)} role="status">
            {row.reason}
          </p>
        ) : null}
      </div>
      <div className="jobs-row-actions">
        <ApplyButton
          status={status}
          busy={busy}
          onApply={() => onApply(job)}
        />
      </div>
    </li>
  );
}

function statusReasonClass(status: JobApplicationStatus): string {
  if (status === "applied") return "jobs-row-status ok";
  if (status === "failed") return "jobs-row-status err";
  if (status === "needs_user_review") return "jobs-row-status warn";
  return "jobs-row-status muted";
}

function ApplyButton({
  status,
  busy,
  onApply,
}: {
  status: JobApplicationStatus;
  busy: boolean;
  onApply: () => void;
}) {
  if (status === "applied") {
    return (
      <button
        type="button"
        className="card-action applied"
        disabled
        aria-label="Applied"
      >
        ✓ Applied
      </button>
    );
  }
  if (status === "applying") {
    // Transient: the apply request is in flight. Button stays disabled
    // and shows the spinner copy until the response lands and the
    // status transitions to applied / needs_user_review / failed.
    return (
      <button
        type="button"
        className="card-action primary"
        disabled
        aria-busy="true"
      >
        Applying…
      </button>
    );
  }
  if (status === "needs_user_review") {
    return (
      <button
        type="button"
        className="card-action warn"
        onClick={onApply}
        disabled={busy}
      >
        Retry · needs review
      </button>
    );
  }
  if (status === "failed") {
    return (
      <button
        type="button"
        className="card-action err"
        onClick={onApply}
        disabled={busy}
      >
        Retry
      </button>
    );
  }
  // available
  return (
    <button
      type="button"
      className="card-action primary"
      onClick={onApply}
      disabled={busy}
      aria-busy={busy}
    >
      {busy ? "Applying…" : "Apply"}
    </button>
  );
}

function ProviderBadges({
  providers,
}: {
  providers: { id: JobProviderId; state: string; mode: string }[];
}) {
  if (providers.length === 0) return null;
  return (
    <ul className="jobs-feed-providers" aria-label="Job board status">
      {providers.map((p) => (
        <li key={p.id} className={`jobs-feed-provider state-${p.state}`}>
          <span className="jobs-feed-provider-name">{PROVIDER_LABEL[p.id]}</span>
          <span className="muted">{p.mode}</span>
        </li>
      ))}
    </ul>
  );
}

