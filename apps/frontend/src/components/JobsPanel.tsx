import { useEffect, useMemo, useState } from "react";
import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPreparationRequest,
  CandidatePackageResponse,
  JobListing,
  JobProviderId,
  JobProviderStatus,
  JobProviderStatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../lib/api";
import { IntegrationCard, type ConnectionState } from "./IntegrationCard";

/**
 * Job-boards panel.
 *
 * Renders one sample card per provider (Greenhouse, Lever, Ashby)
 * sourced from the backend. Per ADR-0005 the providers are read-only
 * and fixture-first; applying remains §12-blocked and is gated
 * through the approvals surface.
 */
export function JobsPanel() {
  const [status, setStatus] = useState<Loadable<JobProviderStatusResponse>>({
    state: "loading",
  });
  const [listings, setListings] = useState<Loadable<JobListing[]>>({ state: "loading" });
  const [activeProvider, setActiveProvider] = useState<JobProviderId | null>(null);
  const [prepResult, setPrepResult] = useState<PrepResultState>({ state: "idle" });
  const [candidate, setCandidate] = useState<CandidateState>({ state: "idle" });

  useEffect(() => {
    let cancelled = false;
    void api.jobs.status()
      .then((v) => { if (!cancelled) setStatus({ state: "ok", value: v }); })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setStatus({ state: "error", message, code });
      });
    void api.jobs.listings(1)
      .then((v) => { if (!cancelled) setListings({ state: "ok", value: v.listings }); })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setListings({ state: "error", message, code });
      });
    return () => { cancelled = true; };
  }, []);

  const byProvider = useMemo(() => indexByProvider(listings, status), [listings, status]);

  async function runPrepareDryRun(listing: JobListing) {
    setActiveProvider(listing.provider);
    setPrepResult({ state: "loading", provider: listing.provider });
    try {
      const body = sampleApplicationFor(listing);
      const result = await api.jobs.prepareApplication(body);
      setPrepResult({
        state: "prepared",
        provider: listing.provider,
        pkg: result.package,
        warnings: result.warnings,
      });
    } catch (e) {
      const { message } = errorMessage(e);
      setPrepResult({ state: "error", provider: listing.provider, message });
    }
  }

  async function runApply(listing: JobListing) {
    setActiveProvider(listing.provider);
    setCandidate({ state: "loading", provider: listing.provider });
    setPrepResult({ state: "idle" });
    try {
      const cand = await api.jobs.candidatePackage(listing.id);
      setCandidate({
        state: "review",
        provider: listing.provider,
        package: cand,
        editedPrep: cand.recommendedPreparation,
      });
    } catch (e) {
      const { message } = errorMessage(e);
      setCandidate({ state: "error", provider: listing.provider, message });
    }
  }

  async function submitCandidate(prep: ApplicationPreparationRequest) {
    setCandidate((prev) =>
      prev.state === "review"
        ? { ...prev, state: "preparing" }
        : prev,
    );
    try {
      const prepared = await api.jobs.prepareApplication({
        ...prep,
        consent: { reviewed: true, authorizesSubmission: true },
      });
      setPrepResult({
        state: "prepared",
        provider: prep.jobId.split(":")[0] as JobProviderId,
        pkg: prepared.package,
        warnings: prepared.warnings,
      });
      setCandidate({ state: "idle" });
    } catch (e) {
      const { message } = errorMessage(e);
      setCandidate((prev) =>
        prev.state === "preparing" || prev.state === "review"
          ? { state: "error", provider: prev.provider, message }
          : { state: "error", provider: null, message },
      );
    }
  }

  function dismissCandidate() {
    setCandidate({ state: "idle" });
  }

  async function runSubmitDryRun(pkg: ApplicationPackage) {
    setPrepResult((prev) => ({
      ...(prev as PrepResultPrepared),
      state: "submitting",
    } as PrepResultState));
    try {
      const result = await api.jobs.submitApplication(pkg.id, {
        acknowledgeStub: true,
      });
      // Granted-but-deferred path. With no prior approval the backend
      // returns 409 with an approval id; that path falls into catch.
      setPrepResult({
        state: "submitted-stub",
        provider: pkg.provider,
        pkg: result.package,
        reason: result.reason,
      });
    } catch (e) {
      const { message, code } = errorMessage(e);
      setPrepResult({
        state: "approval-required",
        provider: pkg.provider,
        message,
        code,
        pkg,
      });
    }
  }

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Jobs</h2>
        <p className="panel-sub">
          Read-only public listings from Greenhouse, Lever, and Ashby.
          Applying is a high-risk action: submission stays stubbed and
          requires explicit per-action approval (CLAUDE.md §12).
        </p>
      </header>
      <div className="card-grid">
        {(["greenhouse", "lever", "ashby"] as JobProviderId[]).map((id) => (
          <ProviderCard
            key={id}
            providerId={id}
            data={byProvider[id]}
            onPrepare={runPrepareDryRun}
            onApply={runApply}
            active={activeProvider === id}
            prepResult={prepResult.provider === id ? prepResult : null}
            onSubmit={runSubmitDryRun}
          />
        ))}
      </div>
      {candidate.state === "loading" ? (
        <p className="prep-note" role="status">Loading candidate package…</p>
      ) : null}
      {candidate.state === "error" ? (
        <div className="prep-result error" role="alert">
          <p>Apply failed: {candidate.message}</p>
        </div>
      ) : null}
      {candidate.state === "review" || candidate.state === "preparing" ? (
        <CandidateReviewBlock
          state={candidate}
          onSubmit={submitCandidate}
          onCancel={dismissCandidate}
          onEdit={(prep) =>
            setCandidate((prev) =>
              prev.state === "review" ? { ...prev, editedPrep: prep } : prev,
            )
          }
        />
      ) : null}
    </section>
  );
}

interface ProviderCardProps {
  providerId: JobProviderId;
  data: ProviderRow;
  onPrepare: (l: JobListing) => void;
  onApply: (l: JobListing) => void;
  onSubmit: (pkg: ApplicationPackage) => void;
  active: boolean;
  prepResult: PrepResultState | null;
}

function ProviderCard({
  providerId,
  data,
  onPrepare,
  onApply,
  onSubmit,
  active,
  prepResult,
}: ProviderCardProps) {
  const meta = PROVIDER_META[providerId];
  const state = data.state;
  const note = data.note;
  return (
    <IntegrationCard
      title={meta.title}
      subtitle={meta.subtitle}
      icon={<JobIcon />}
      state={state}
      stateNote={note}
      devLabel={data.mode === "live" ? `live · ${providerId}` : `fixture · ${providerId}`}
    >
      {state === "loading" ? (
        <SkeletonRows lines={2} />
      ) : state === "error" ? (
        <p className="error" role="alert">{note}</p>
      ) : data.listing ? (
        <>
          <ul className="snippet-list" aria-label={`${meta.title} sample listing`}>
            <li className="snippet-row">
              <span className="snippet-tag">
                {data.listing.fixture ? "FIXTURE" : "LIVE"}
              </span>
              <div className="snippet-main">
                <p className="snippet-primary">
                  <a href={data.listing.url} target="_blank" rel="noopener noreferrer">
                    {data.listing.title}
                  </a>
                </p>
                <p className="snippet-secondary">
                  {data.listing.company} · {data.listing.location}
                  {data.listing.team ? ` · ${data.listing.team}` : ""}
                </p>
                <p className="snippet-secondary">{data.listing.summary}</p>
              </div>
              <span className="snippet-meta">
                {formatPostedAt(data.listing.postedAt)}
              </span>
            </li>
          </ul>
          <div className="card-actions">
            <button
              type="button"
              className="card-action primary"
              onClick={() => onApply(data.listing!)}
            >
              Apply
            </button>
            <button
              type="button"
              className="card-action"
              disabled={active && prepResult?.state === "loading"}
              onClick={() => onPrepare(data.listing!)}
            >
              {active && prepResult?.state === "loading"
                ? "Preparing…"
                : "Prepare (dry run)"}
            </button>
            {prepResult ? (
              <PrepStateBlock result={prepResult} onSubmit={onSubmit} />
            ) : null}
          </div>
        </>
      ) : (
        <p className="error" role="alert">
          {note ?? "No sample listing returned."}
        </p>
      )}
    </IntegrationCard>
  );
}

function PrepStateBlock({
  result,
  onSubmit,
}: {
  result: PrepResultState;
  onSubmit: (pkg: ApplicationPackage) => void;
}) {
  if (result.state === "loading" || result.state === "idle") return null;
  if (result.state === "error") {
    return (
      <p className="error" role="alert">
        Prepare failed: {result.message}
      </p>
    );
  }
  if (result.state === "prepared") {
    return (
      <div className="prep-result">
        <p className="prep-note">
          Prepared package <code>{result.pkg.id.slice(0, 12)}…</code>{" "}
          (dummy mode: {result.pkg.dummyMode ? "on" : "off"}).
        </p>
        {result.warnings.length > 0 ? (
          <ul className="prep-warnings">
            {result.warnings.map((w) => (
              <li key={w}>⚠ {w}</li>
            ))}
          </ul>
        ) : null}
        <details className="prep-preview">
          <summary>Provider preview ({result.pkg.providerPreview.shape})</summary>
          <pre>
            {result.pkg.providerPreview.summaryLines.join("\n")}
          </pre>
        </details>
        <button
          type="button"
          className="card-action"
          onClick={() => onSubmit(result.pkg)}
        >
          Request submission approval
        </button>
      </div>
    );
  }
  if (result.state === "submitting") {
    return <p className="prep-note">Requesting approval…</p>;
  }
  if (result.state === "approval-required") {
    return (
      <p className="prep-note" role="status">
        Approval required ({result.code ?? "approval_required"}): {result.message}{" "}
        Decide it at <code>/api/approvals/pending</code>, then retry with the id.
      </p>
    );
  }
  if (result.state === "submitted-stub") {
    return (
      <p className="prep-note" role="status">
        Submission stub recorded: {result.reason}
      </p>
    );
  }
  return null;
}

interface ProviderRow {
  state: ConnectionState;
  note: string;
  mode: "fixture" | "live";
  listing: JobListing | null;
}

const PROVIDER_META: Record<
  JobProviderId,
  { title: string; subtitle: string }
> = {
  greenhouse: { title: "Greenhouse", subtitle: "ATS · public board API" },
  lever: { title: "Lever", subtitle: "ATS · public postings API" },
  ashby: { title: "Ashby", subtitle: "ATS · public posting API" },
};

function indexByProvider(
  listings: Loadable<JobListing[]>,
  status: Loadable<JobProviderStatusResponse>,
): Record<JobProviderId, ProviderRow> {
  const out: Record<JobProviderId, ProviderRow> = {
    greenhouse: emptyRow("loading", "Loading…", "fixture"),
    lever: emptyRow("loading", "Loading…", "fixture"),
    ashby: emptyRow("loading", "Loading…", "fixture"),
  };
  const statusByProvider = new Map<JobProviderId, JobProviderStatus>();
  if (status.state === "ok") {
    for (const p of status.value.providers) statusByProvider.set(p.id, p);
  }
  for (const id of Object.keys(out) as JobProviderId[]) {
    const s = statusByProvider.get(id);
    const mode = s?.mode ?? "fixture";
    if (listings.state === "loading" || status.state === "loading") {
      out[id] = { state: "loading", note: "Loading…", mode, listing: null };
      continue;
    }
    if (listings.state === "error") {
      out[id] = {
        state: "error",
        note: listings.message,
        mode,
        listing: null,
      };
      continue;
    }
    const listing = listings.value.find((l) => l.provider === id) ?? null;
    const baseState: ConnectionState = s?.state === "error"
      ? "error"
      : mode === "fixture"
        ? "mocked"
        : "connected";
    out[id] = {
      state: baseState,
      note: s?.notes ?? "",
      mode,
      listing,
    };
  }
  return out;
}

function emptyRow(
  state: ConnectionState,
  note: string,
  mode: "fixture" | "live",
): ProviderRow {
  return { state, note, mode, listing: null };
}

function formatPostedAt(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type CandidateIdle = { state: "idle"; provider?: undefined };
type CandidateLoading = { state: "loading"; provider: JobProviderId };
type CandidateReview = {
  state: "review";
  provider: JobProviderId;
  package: CandidatePackageResponse;
  editedPrep: ApplicationPreparationRequest;
};
type CandidatePreparing = {
  state: "preparing";
  provider: JobProviderId;
  package: CandidatePackageResponse;
  editedPrep: ApplicationPreparationRequest;
};
type CandidateError = {
  state: "error";
  provider: JobProviderId | null;
  message: string;
};
type CandidateState =
  | CandidateIdle
  | CandidateLoading
  | CandidateReview
  | CandidatePreparing
  | CandidateError;

type PrepResultIdle = { state: "idle"; provider?: undefined };
type PrepResultLoading = { state: "loading"; provider: JobProviderId };
type PrepResultPrepared = {
  state: "prepared";
  provider: JobProviderId;
  pkg: ApplicationPackage;
  warnings: string[];
};
type PrepResultSubmitting = {
  state: "submitting";
  provider: JobProviderId;
  pkg: ApplicationPackage;
};
type PrepResultApprovalRequired = {
  state: "approval-required";
  provider: JobProviderId;
  message: string;
  code: string | undefined;
  pkg: ApplicationPackage;
};
type PrepResultSubmittedStub = {
  state: "submitted-stub";
  provider: JobProviderId;
  pkg: ApplicationPackage;
  reason: string;
};
type PrepResultError = {
  state: "error";
  provider: JobProviderId;
  message: string;
};
type PrepResultState =
  | PrepResultIdle
  | PrepResultLoading
  | PrepResultPrepared
  | PrepResultSubmitting
  | PrepResultApprovalRequired
  | PrepResultSubmittedStub
  | PrepResultError;

function sampleApplicationFor(listing: JobListing): ApplicationPreparationRequest {
  // Invented, clearly-non-real applicant data per frontend/CLAUDE.md §4.
  return {
    jobId: listing.id,
    contact: {
      firstName: "Sample",
      lastName: "Applicant",
      email: "sample.applicant@example.invalid",
      phone: null,
      location: "Remote",
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
    },
    resume: {
      id: "fixture-resume",
      source: "local-fixture",
      name: "Resume-sample.pdf",
      mimeType: "application/pdf",
      webViewLink: null,
    },
    coverLetter: null,
    workAuthorization: "decline-to-state",
    preferredLocation: null,
    customAnswers: [],
    source: "waz-dry-run",
    referral: null,
    eeo: null,
    consent: {
      reviewed: true,
      authorizesSubmission: true,
    },
  };
}

function SkeletonRows({ lines }: { lines: number }) {
  return (
    <ul className="skeleton" aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <li key={i} className="skeleton-line" />
      ))}
    </ul>
  );
}

function CandidateReviewBlock({
  state,
  onSubmit,
  onCancel,
  onEdit,
}: {
  state: CandidateReview | CandidatePreparing;
  onSubmit: (prep: ApplicationPreparationRequest) => void;
  onCancel: () => void;
  onEdit: (prep: ApplicationPreparationRequest) => void;
}) {
  const { package: pkg, editedPrep } = state;
  const isSubmitting = state.state === "preparing";
  return (
    <div className="prep-result candidate-review" role="region" aria-label="Application review">
      <header className="candidate-head">
        <h3>{pkg.job.title}</h3>
        <p className="muted">
          {pkg.job.company} · {pkg.job.location} · {pkg.job.provider}
        </p>
        <p className="muted">
          Submission mode: <strong>{pkg.submissionMode}</strong>
          {pkg.testMode ? " (test mode)" : ""}
        </p>
        {pkg.submissionMode === "handoff-only" ? (
          <p className="prep-note">
            Per CLAUDE.md §12 this slice does NOT submit applications to
            third-party boards. The prepared package will be inspectable
            via the approval surface and the audit log; final submission
            is a manual hand-off (use the job URL above).
          </p>
        ) : null}
      </header>

      <dl className="email-preview">
        <dt>Resume</dt>
        <dd>
          <ResumeChooser
            candidates={pkg.resumeCandidates}
            current={editedPrep.resume}
            onChange={(ref) => onEdit({ ...editedPrep, resume: ref })}
            note={pkg.driveLookupAttempted ? pkg.driveLookupNote : "Drive lookup skipped — connect Google to detect resumes."}
            disabled={isSubmitting}
          />
        </dd>

        <dt>Contact</dt>
        <dd>
          {editedPrep.contact.firstName} {editedPrep.contact.lastName}
          {" — "}
          <a href={`mailto:${editedPrep.contact.email}`}>{editedPrep.contact.email}</a>
          {editedPrep.contact.phone ? ` · ${editedPrep.contact.phone}` : ""}
          {editedPrep.contact.location ? ` · ${editedPrep.contact.location}` : ""}
        </dd>

        {pkg.job.customQuestions.length > 0 ? (
          <>
            <dt>Custom questions</dt>
            <dd>
              <ul className="prep-warnings">
                {pkg.job.customQuestions.map((q) => (
                  <li key={q.id}>
                    {q.required ? "★ " : ""}
                    {q.label} ({q.kind})
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}

        {pkg.missingRequiredFields.length > 0 ? (
          <>
            <dt>Missing</dt>
            <dd>
              <ul className="prep-warnings">
                {pkg.missingRequiredFields.map((f) => (
                  <li key={f}>⚠ {f}</li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
      </dl>

      <div className="email-actions">
        <button
          type="button"
          className="card-action primary"
          disabled={isSubmitting}
          onClick={() => onSubmit(editedPrep)}
        >
          {isSubmitting ? "Preparing…" : "Approve & prepare package"}
        </button>
        <button
          type="button"
          className="card-action"
          disabled={isSubmitting}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function ResumeChooser({
  candidates,
  current,
  onChange,
  note,
  disabled,
}: {
  candidates: ApplicationDocumentRef[];
  current: ApplicationDocumentRef | null;
  onChange: (ref: ApplicationDocumentRef | null) => void;
  note: string;
  disabled: boolean;
}) {
  if (candidates.length === 0) {
    return (
      <p className="muted">
        {note}
      </p>
    );
  }
  return (
    <>
      <select
        className="email-input"
        value={current?.id ?? ""}
        disabled={disabled}
        onChange={(e) => {
          const id = e.target.value;
          const ref = candidates.find((c) => c.id === id) ?? null;
          onChange(ref);
        }}
      >
        {candidates.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.mimeType})
          </option>
        ))}
      </select>
      {current?.webViewLink ? (
        <p className="prep-note">
          <a href={current.webViewLink} target="_blank" rel="noreferrer">
            Open in Drive ↗
          </a>
        </p>
      ) : null}
    </>
  );
}

function JobIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" />
    </svg>
  );
}
