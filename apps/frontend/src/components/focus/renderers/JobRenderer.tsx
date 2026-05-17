import { useCallback, useEffect, useState } from "react";
import type {
  ApplicationRecord,
  CanonicalJob,
  JobApplicationStatus,
  JobDetail,
  JobMatchScore,
  ScoredCanonicalJob,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { useApplyToJob } from "../../../lib/jobs/applyToJob";
import { speak } from "../../../lib/voice";
import { useCommand, type ActiveContextDescriptor } from "../../command/context";
import { JobApplyProgress } from "../../jobs/JobApplyProgress";
import { ContentBlock } from "../../content/ContentBlock";
import { ApplicationExecutionView } from "../../jobs/ApplicationExecutionView";

const POLL_INTERVAL_MS = 1_500;
const APPLY_RECORD_POLL_WINDOW_MS = 120_000;

/**
 * Focus renderer for a canonical job. Shows a richer detail view than
 * the rail row: header (title, company, location, salary, employment
 * type), description, structured responsibilities + requirements,
 * current application state, an Apply button, and (only when valid)
 * an "Open original posting" link.
 *
 * Provider names (Greenhouse / Lever / Ashby) are intentionally
 * **not** rendered. They live in the backend record's `sources[]`
 * for audit and debugging; they are not user-facing metadata. The
 * UI treats every source-or-fixture detail as backend plumbing.
 *
 * Two reads run in parallel on mount:
 *   1. `/api/jobs/:providerId` → `JobDetail` for the rich text fields.
 *   2. `/api/jobs/application-records` → records for live state.
 *
 * The canonical-id is the durable handle; the provider-prefixed id used
 * for the detail fetch comes from `canonicalJob.sources[0].jobId`.
 */
export function JobRenderer({
  canonicalId,
  job,
  expectApplicationRun = false,
}: {
  canonicalId: string;
  /** When the caller already had the canonical job in hand, skip the fetch. */
  job: CanonicalJob | null;
  /**
   * True immediately after an Apply click from another surface. The
   * backend creates the durable row after some prerequisite work, so
   * the renderer polls briefly even when the first record read is null.
   */
  expectApplicationRun?: boolean;
}) {
  const [state, setState] = useState<Loadable<CanonicalJob>>(
    job ? { state: "ok", value: job } : { state: "loading" },
  );
  const [detail, setDetail] = useState<Loadable<JobDetail>>({ state: "loading" });
  const [record, setRecord] = useState<ApplicationRecord | null>(null);
  const [recordPollUntil, setRecordPollUntil] = useState<number | null>(null);
  const { registerHandlers, registerActiveContext } = useCommand();
  const { applyToJob, busyById, errorById } = useApplyToJob();
  const busy = state.state === "ok" ? busyById.has(state.value.id) : false;
  const error =
    state.state === "ok" ? (errorById.get(state.value.id) ?? null) : null;

  // 1. Canonical job — either passed in, or looked up via /available.
  useEffect(() => {
    if (job) {
      setState({ state: "ok", value: job });
      return;
    }
    let cancelled = false;
    setState({ state: "loading" });
    void api.jobs
      .available()
      .then((v) => {
        if (cancelled) return;
        const match = v.jobs.find((jj) => jj.id === canonicalId);
        if (match) setState({ state: "ok", value: match });
        else
          setState({
            state: "error",
            message: "Job not found — it may have already been applied to.",
          });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [canonicalId, job]);

  // 2. JobDetail (description / responsibilities / requirements). Keyed
  //    off the canonical job's primary source — the per-provider id is
  //    what the existing detail route accepts.
  useEffect(() => {
    if (state.state !== "ok") return;
    const primary = state.value.sources[0];
    if (!primary) {
      setDetail({ state: "error", message: "Canonical job has no provider sighting." });
      return;
    }
    let cancelled = false;
    setDetail({ state: "loading" });
    void api.jobs
      .detail(primary.jobId)
      .then((v) => {
        if (!cancelled) setDetail({ state: "ok", value: v.job });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setDetail({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [state]);

  // 3. Application record — separate read so the detail surface knows
  //    whether the operator has already applied.
  const refreshRecord = useCallback(async () => {
    try {
      const v = await api.jobs.applicationRecords();
      const match = v.records.find((r) => r.canonicalJobId === canonicalId);
      setRecord(match ?? null);
      if (match && match.status !== "applying") {
        setRecordPollUntil(null);
      }
      return match ?? null;
    } catch {
      return null;
    }
  }, [canonicalId]);

  useEffect(() => {
    void refreshRecord();
  }, [refreshRecord]);

  useEffect(() => {
    if (!expectApplicationRun) return;
    setRecordPollUntil(Date.now() + APPLY_RECORD_POLL_WINDOW_MS);
  }, [expectApplicationRun, canonicalId]);

  // Poll while applying, and also during the short gap after an Apply
  // click but before the backend's durable row exists. Without this,
  // a rail Apply click can leave the Focus Panel on the static job
  // description until the long-running POST returns.
  useEffect(() => {
    const shouldPoll =
      record?.status === "applying" ||
      (recordPollUntil !== null && Date.now() < recordPollUntil);
    if (!shouldPoll) return;
    const tick = async () => {
      const next = await refreshRecord();
      if (!next && recordPollUntil !== null && Date.now() >= recordPollUntil) {
        setRecordPollUntil(null);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [record?.status, recordPollUntil, refreshRecord]);

  const onApply = useCallback(async () => {
    if (state.state !== "ok") return;
    const j = state.value;
    setRecordPollUntil(Date.now() + APPLY_RECORD_POLL_WINDOW_MS);
    // The job is already focused (this renderer IS the Focus Panel
    // detail), so skip the re-focus side-effect the hook applies when
    // called from the rail.
    const next = await applyToJob(j, { openCenterWidget: false });
    if (next) {
      setRecord(next);
      if (next.status === "applied") {
        speak("Application submitted.");
      } else if (next.status === "failed") {
        speak("That failed.");
      } else if (
        next.status === "needs_user_action" ||
        next.status === "needs_user_review"
      ) {
        speak("Needs your input.");
      }
    } else {
      // applyToJob captured the failure into errorById; play the failure
      // ack so voice + visual stay in sync.
      setRecordPollUntil(null);
      speak("That failed.");
    }
    void refreshRecord();
  }, [state, applyToJob, refreshRecord]);

  // Expose `apply` as a command while this job is the active focus.
  useEffect(() => {
    if (state.state !== "ok") return;
    const unregister = registerHandlers({
      apply: () => onApply(),
    });
    return unregister;
  }, [registerHandlers, state.state, onApply]);

  // ADR-0015 active-context. Jobs don't expose an `onModify` channel
  // yet — there's no editable body to revise — but they DO publish a
  // descriptor so the orchestrator can route "apply to this" + future
  // "hide this" / "save this for later" without each new command
  // growing bespoke plumbing.
  useEffect(() => {
    if (state.state !== "ok") return;
    const unregister = registerActiveContext(() => {
      if (state.state !== "ok") return null;
      const j = state.value;
      const desc: ActiveContextDescriptor = {
        kind: "job",
        canonicalId: j.id,
        title: j.title,
        company: j.company,
        supports: ["apply"],
      };
      return desc;
    });
    return unregister;
  }, [registerActiveContext, state]);

  if (state.state === "loading") {
    return <p className="muted body-msg">Loading job…</p>;
  }
  if (state.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {state.message}
      </p>
    );
  }

  const j = state.value;
  const showExecutionWorkspace = record !== null || recordPollUntil !== null;
  const status: JobApplicationStatus =
    record?.status ?? (showExecutionWorkspace ? "applying" : "available");
  const isSample = isSampleJob(j);
  const externalUrl = pickExternalPostingUrl(j);
  const match = (j as ScoredCanonicalJob).match ?? null;

  return (
    <article className="focus-job">
      <header className="focus-job-head">
        <h2>{j.title}</h2>
        <p className="muted focus-job-sub">
          <span className="focus-job-company">
            {j.company || "Company unavailable"}
          </span>
          {j.location ? <> · {j.location}</> : null}
          {j.compensation ? (
            <> · <span className="focus-job-comp">{j.compensation.display}</span></>
          ) : null}
          {j.employmentType ? <> · {j.employmentType}</> : null}
        </p>
        <p className="focus-job-tags">
          {j.remote ? <span className="jobs-row-tag remote">Remote</span> : null}
          {isSample ? (
            <span
              className="jobs-row-tag sample"
              title="Bundled sample posting — no live external link"
            >
              Sample posting
            </span>
          ) : null}
          {match ? (
            <span
              className={`jobs-row-tag tier-${match.tier}`}
              title={`Match score ${Math.round(match.score)}/100`}
            >
              {tierLabel(match.tier)}
            </span>
          ) : null}
        </p>
      </header>

      {match ? <MatchAnalysis match={match} /> : null}

      {showExecutionWorkspace ? (
        record ? (
          <ApplicationExecutionView
            jobTitle={j.title}
            company={j.company || "Company unavailable"}
            externalUrl={externalUrl}
            record={record}
          />
        ) : (
          <PendingApplicationRun />
        )
      ) : (
        <>
          <p className="focus-job-summary">{j.summary}</p>
          <DetailBody detail={detail} fallbackSummary={j.summary} />
        </>
      )}

      <footer className="focus-job-actions" aria-label="Application controls">
        <div className="focus-job-actions-row">
          <ApplyAction
            status={status}
            busy={busy}
            onApply={onApply}
            externalUrl={externalUrl}
          />
        </div>
        {error ? (
          <p className="error body-msg" role="alert">
            Apply failed: {error}
          </p>
        ) : null}
        {!externalUrl && isSample ? (
          <p className="muted body-msg">
            No external posting link is available for this sample job.
          </p>
        ) : null}
      </footer>

    </article>
  );
}

function PendingApplicationRun() {
  return (
    <section className="focus-job-exec" aria-label="Application execution">
      <header className="focus-job-exec-head">
        <h3>Application progress</h3>
        <span className="focus-job-exec-state state-applying">Running</span>
      </header>
      <JobApplyProgress
        status="applying"
        steps={[
          {
            stage: "preparing",
            label: "Opening application",
            status: "active",
            at: new Date().toISOString(),
          },
        ]}
        reason={null}
        compact={false}
      />
    </section>
  );
}

function DetailBody({
  detail,
  fallbackSummary,
}: {
  detail: Loadable<JobDetail>;
  fallbackSummary: string;
}) {
  if (detail.state === "loading") {
    return <p className="muted body-msg">Loading full posting…</p>;
  }
  if (detail.state === "error") {
    return (
      <p className="muted body-msg">
        Could not load the full posting ({detail.message}). Showing
        summary only.
      </p>
    );
  }
  const d = detail.value;
  const hasStructured = d.responsibilities.length + d.requirements.length > 0;
  const html = (d.descriptionHtml || "").trim();
  const markdown = (d.descriptionMarkdown || "").trim();
  // Prefer the rich HTML rendering when the provider supplied it.
  // The frontend sanitizer is the only safety gate the backend
  // depends on for this surface; raw HTML never reaches React as
  // plain text. When only markdown / plain text is available, the
  // ContentBlock's `markdown` kind handles the same allowlist path.
  return (
    <>
      {html ? (
        <section className="focus-job-section" aria-label="Description">
          <h3 className="focus-bank-sub">Description</h3>
          <ContentBlock
            kind="sanitized_html"
            html={html}
            ariaLabel="Job description"
          />
        </section>
      ) : markdown && markdown !== fallbackSummary ? (
        <section className="focus-job-section" aria-label="Description">
          <h3 className="focus-bank-sub">Description</h3>
          <ContentBlock
            kind="markdown"
            markdown={markdown}
            ariaLabel="Job description"
          />
        </section>
      ) : null}
      {hasStructured ? (
        <>
          {d.responsibilities.length > 0 ? (
            <section
              className="focus-job-section"
              aria-label="Responsibilities"
            >
              <h3 className="focus-bank-sub">Responsibilities</h3>
              <ul className="focus-job-bullets">
                {d.responsibilities.map((r, i) => (
                  <li key={`resp-${i}`}>{r}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {d.requirements.length > 0 ? (
            <section
              className="focus-job-section"
              aria-label="Requirements"
            >
              <h3 className="focus-bank-sub">Requirements</h3>
              <ul className="focus-job-bullets">
                {d.requirements.map((r, i) => (
                  <li key={`req-${i}`}>{r}</li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function tierLabel(tier: JobMatchScore["tier"]): string {
  switch (tier) {
    case "bullseye":
      return "Bullseye";
    case "strong":
      return "Strong match";
    case "good":
      return "Good match";
    case "weak":
      return "Weak match";
    case "reject":
      return "Rejected";
  }
}

/**
 * Profile-aware match analysis. Renders the structured score the
 * ranking engine produced: tier, one-sentence summary, salary + location
 * fit, positive reasons, and any concerns. Always honest: an
 * unknown-salary senior role surfaces a "comp not listed" concern
 * rather than pretending the role is confirmed.
 */
function MatchAnalysis({ match }: { match: JobMatchScore }) {
  return (
    <section
      className={`focus-job-match tier-${match.tier}`}
      aria-label="Match analysis"
    >
      <header className="focus-job-match-head">
        <span className={`focus-job-match-tier tier-${match.tier}`}>
          {tierLabel(match.tier)}
        </span>
        <span className="focus-job-match-score">
          Score {Math.round(match.score)}/100
        </span>
      </header>
      <p className="focus-job-match-summary">{match.summary}</p>
      <dl className="focus-job-match-grid">
        <div>
          <dt>Compensation</dt>
          <dd>{match.compensation.reasoning}</dd>
        </div>
        <div>
          <dt>Location</dt>
          <dd>{match.location.reasoning}</dd>
        </div>
      </dl>
      {match.tags.length > 0 ? (
        <p
          className="focus-job-match-tags"
          aria-label="Match tags"
        >
          {match.tags.map((t) => (
            <span key={t} className="focus-job-match-tag">
              {t}
            </span>
          ))}
        </p>
      ) : null}
      {match.reasons.length > 0 ? (
        <div className="focus-job-match-reasons">
          <h4>Why it fits</h4>
          <ul>
            {match.reasons.map((r, i) => (
              <li key={`r-${i}`}>{r}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {match.concerns.length > 0 ? (
        <div className="focus-job-match-concerns">
          <h4>Concerns</h4>
          <ul>
            {match.concerns.map((c, i) => (
              <li key={`c-${i}`}>{c}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function ApplyAction({
  status,
  busy,
  onApply,
  externalUrl,
}: {
  status: JobApplicationStatus;
  busy: boolean;
  onApply: () => void;
  /** Validated external posting URL, or null when nothing safe to link to. */
  externalUrl: string | null;
}) {
  if (status === "needs_user_action") {
    return (
      <>
        {externalUrl ? (
          <a
            className="card-action warn"
            href={externalUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open application page
          </a>
        ) : (
          <button
            type="button"
            className="card-action warn"
            disabled
            title="No external application page is available for this job."
          >
            Action needed
          </button>
        )}
      </>
    );
  }
  const label =
    status === "applied"
      ? "✓ Applied"
      : status === "applying"
        ? "Applying…"
        : status === "failed"
          ? "Retry"
          : status === "needs_user_review"
            ? "Retry · review"
            : "Apply";
  const disabled =
    status === "applied" || status === "applying" || busy;
  const className =
    status === "applied"
      ? "card-action applied"
      : status === "needs_user_review"
        ? "card-action warn"
        : status === "failed"
          ? "card-action err"
          : "card-action primary";
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={onApply}
        disabled={disabled}
        aria-busy={status === "applying" || busy}
      >
        {busy && status === "available" ? "Applying…" : label}
      </button>
      {externalUrl ? (
        <a
          className="focus-job-link"
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open original posting ↗
        </a>
      ) : null}
    </>
  );
}

/**
 * True iff every recorded source for this canonical job is a bundled
 * fixture. We hide the external posting link for these (the URLs are
 * placeholders against invented org slugs and 404 in practice) and
 * surface a single "Sample posting" pill instead. Live (non-fixture)
 * sources always get their own URL through validation.
 */
function isSampleJob(j: CanonicalJob): boolean {
  if (j.sources.length === 0) return false;
  return j.sources.every((s) => s.fixture);
}

/**
 * Pick the first valid external posting URL across the canonical
 * job's sources. Returns null when:
 *
 *   - The job is fixture-only (URLs point at invented org slugs).
 *   - No source carries a syntactically valid http(s) URL.
 *   - The backend's URL validator has already marked every live
 *     source's URL as broken (`urlValid === false`).
 *
 * `urlValid === null` (unchecked) is treated as "probably ok" —
 * we render the link optimistically. The first probe primes the
 * cache; subsequent reads honour the verdict.
 */
function pickExternalPostingUrl(j: CanonicalJob): string | null {
  for (const source of j.sources) {
    if (source.fixture) continue;
    if (source.urlValid === false) continue;
    // Prefer the canonicalized apply URL when the backend recorded
    // one; fall back to the raw source URL.
    const candidate = source.applyUrl ?? source.url;
    if (isSafeHttpsUrl(candidate)) return candidate;
  }
  // No live source produced a usable URL. Try the canonical primary URL
  // as a last resort, but only if it's syntactically safe AND the job
  // is not entirely fixture-flagged AND at least one live source still
  // looks reachable (so we don't recommend the primaryUrl when the
  // single live source it came from was just marked broken).
  const liveSources = j.sources.filter((s) => !s.fixture);
  const someLiveOk = liveSources.some((s) => s.urlValid !== false);
  if (someLiveOk && isSafeHttpsUrl(j.primaryUrl)) {
    return j.primaryUrl;
  }
  return null;
}

/**
 * Reject anything that is not a syntactically-valid http(s) absolute
 * URL. This is a precondition for rendering an external link from
 * untrusted-looking data; it cannot promise the link resolves, but
 * it does promise we never render `javascript:`, relative paths, or
 * malformed strings as clickable links.
 */
function isSafeHttpsUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** Exported for unit tests; not part of the public renderer API. */
export const TEST_ONLY = { isSampleJob, pickExternalPostingUrl, isSafeHttpsUrl };
