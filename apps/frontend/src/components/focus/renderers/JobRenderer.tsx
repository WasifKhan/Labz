import { useEffect, useState } from "react";
import type { CanonicalJob, JobProviderId } from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

const PROVIDER_LABEL: Record<JobProviderId, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
};

export function JobRenderer({
  canonicalId,
  job,
}: {
  canonicalId: string;
  /** When the caller already had the canonical job in hand, skip the fetch. */
  job: CanonicalJob | null;
}) {
  const [state, setState] = useState<Loadable<CanonicalJob>>(
    job ? { state: "ok", value: job } : { state: "loading" },
  );
  const [applying, setApplying] = useState(false);
  const [applyMessage, setApplyMessage] = useState<string | null>(null);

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
        const match = v.jobs.find((j) => j.id === canonicalId);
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

  const onApply = async () => {
    setApplying(true);
    setApplyMessage(null);
    try {
      const res = await api.jobs.applyCanonical(j.id, {
        idempotencyKey: `apply:${j.id}`,
      });
      setApplyMessage(
        res.record.status === "applied"
          ? "Applied (submission staged — §12-deferred)."
          : res.reason,
      );
    } catch (e) {
      const { message } = errorMessage(e);
      setApplyMessage(`Apply failed: ${message}`);
    } finally {
      setApplying(false);
    }
  };

  return (
    <article className="focus-job">
      <header className="focus-job-head">
        <h2>{j.title}</h2>
        <p className="muted">
          {j.company} · {j.location}
          {j.compensation ? ` · ${j.compensation.display}` : ""}
          {j.employmentType ? ` · ${j.employmentType}` : ""}
        </p>
        <p className="focus-job-tags">
          {j.sources.map((s) => (
            <span key={`${s.provider}:${s.externalId}`} className="jobs-row-tag">
              {PROVIDER_LABEL[s.provider]}
              {s.fixture ? " · fixture" : ""}
            </span>
          ))}
          {j.remote ? <span className="jobs-row-tag remote">Remote</span> : null}
        </p>
      </header>
      <p className="focus-job-summary">{j.summary}</p>
      <p>
        <a href={j.primaryUrl} target="_blank" rel="noopener noreferrer">
          Open posting on {PROVIDER_LABEL[j.primaryProvider]} ↗
        </a>
      </p>
      <footer className="focus-job-actions">
        <button
          type="button"
          className="card-action primary"
          onClick={onApply}
          disabled={applying}
        >
          {applying ? "Applying…" : "Apply"}
        </button>
        {applyMessage ? (
          <p className="prep-note" role="status">
            {applyMessage}
          </p>
        ) : null}
      </footer>
    </article>
  );
}
