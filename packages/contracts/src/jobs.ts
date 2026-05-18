// ---------- Job boards (ADR-0005, Greenhouse / Lever / Ashby) ---------

/** Stable identifier per supported provider. Extending requires an ADR. */
export type JobProviderId =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "remotive"
  | "remoteok"
  | "himalayas"
  | "jobicy"
  | "arbeitnow";

/** Connection / readiness state for a single job-board provider. */
export type JobProviderState =
  | "ready" // Provider can return listings (fixture or live).
  | "degraded" // Provider reachable but partial; falling back to fixtures.
  | "fixture-only" // Live fetch disabled; only fixtures are exposed.
  | "error";

/**
 * Whether the backend is configured to attempt live public-API reads
 * for this provider, or stays on its bundled fixtures. Live mode never
 * authorizes a write; it only authorizes read-only public listings.
 */
export type JobProviderMode = "fixture" | "live";

export interface JobProviderStatus {
  id: JobProviderId;
  displayName: string;
  state: JobProviderState;
  mode: JobProviderMode;
  /** Public board / company slug used for live reads when `mode === "live"`. */
  liveBoardSlug: string | null;
  /** Human-readable reason for the current state. Never includes secrets. */
  notes: string;
  /** Whether read-only listing calls are currently authorized. */
  listingsAuthorized: boolean;
  /** Submission is always gated by a fresh approval; this is informational. */
  submissionsAuthorized: false;
}

export interface JobProviderStatusResponse {
  providers: JobProviderStatus[];
  /** True iff at least one provider is `ready` or `fixture-only`. */
  anyReady: boolean;
  /** ISO timestamp the snapshot was produced. */
  timestamp: string;
}

/** Minimised, safe-for-display job listing. Never includes raw payloads. */
export interface JobListing {
  /** Provider-prefixed id: `${provider}:${external_id}`. */
  id: string;
  provider: JobProviderId;
  /** Provider's own id, kept for detail fetches. */
  externalId: string;
  title: string;
  company: string;
  /** Free-form location string (e.g. "Remote · US", "New York, NY"). */
  location: string;
  /** Optional team / department label. */
  team: string | null;
  /** Optional employment type (full-time, contract, intern …). */
  employmentType: string | null;
  /** URL to the public posting. Always opens in a new tab on the client. */
  url: string;
  /**
   * Provider-declared application URL when distinct from the public
   * posting URL. Lever commonly serves the description at `/posting`
   * and the form at `/posting/apply`; the browser driver must use the
   * latter when available.
   */
  applyUrl?: string | null;
  /** ISO timestamp from the provider when available. */
  postedAt: string | null;
  /** Short non-personalised summary, truncated to ~280 chars. */
  summary: string;
  /**
   * Structured compensation range, when the provider exposed one in a
   * dedicated field (Greenhouse `metadata` pay entry, Lever
   * `salaryRange`, Ashby `compensation`). The canonical-jobs repo
   * promotes this onto the canonical row; when it is null, a regex
   * fallback may still extract a range from `summary`.
   */
  compensation: JobCompensation | null;
  /** True iff this listing came from a bundled fixture instead of a live fetch. */
  fixture: boolean;
}

export interface JobListingsResponse {
  listings: JobListing[];
  /** Whether any listing in this response was fetched live. */
  liveFetchUsed: boolean;
  timestamp: string;
}

export interface JobDetail extends JobListing {
  /** Plain-text description (markdown allowed); never raw HTML. */
  descriptionMarkdown: string;
  /**
   * Rich description in HTML form, as the provider serves it (with
   * entities decoded once at the API boundary). The frontend runs
   * this through its allowlist sanitizer before rendering. Empty
   * when the provider exposed only plain text or markdown.
   *
   * The backend MUST NOT trust this string for any logic — it is
   * passthrough content destined exclusively for the sanitized
   * renderer.
   */
  descriptionHtml: string;
  /** Provider-declared custom questions if exposed (Greenhouse only today). */
  customQuestions: JobCustomQuestion[];
  /** True iff the provider's API exposed an `apply_url` for hand-off. */
  hasApplyUrl: boolean;
  /**
   * Bullet-style responsibilities, when the provider listing supplied a
   * structured "what you'll do" section. Empty when the provider posted
   * a free-form description. Plain text only — never HTML.
   */
  responsibilities: string[];
  /**
   * Bullet-style requirements / qualifications, when the provider
   * listing supplied a structured "what we look for" section. Empty
   * when not available. Plain text only — never HTML.
   */
  requirements: string[];
}

export interface JobCustomQuestion {
  id: string;
  label: string;
  /** "text", "textarea", "select", "checkbox", "file". */
  kind: "text" | "textarea" | "select" | "checkbox" | "file";
  required: boolean;
  /** Provided choices when `kind === "select"`. */
  options: string[];
}

export interface JobDetailResponse {
  job: JobDetail;
  timestamp: string;
}

// ---- Application package ---------------------------------------------

export type WorkAuthStatus =
  /** Eligible to work without sponsorship. */
  | "authorized"
  /** Will require sponsorship now or in the future. */
  | "requires-sponsorship"
  /** Prefer not to say. */
  | "decline-to-state";

export interface ApplicantContact {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  /** City / region freeform; never a precise address. */
  location: string | null;
  /** Optional public profile URLs. */
  linkedinUrl: string | null;
  portfolioUrl: string | null;
  githubUrl: string | null;
}

/**
 * Reference to a document held outside this process. The runtime
 * Drive / file-store resolves the reference at submission time; the
 * application package never inlines binary content.
 */
export interface ApplicationDocumentRef {
  /** Stable id assigned by the file-store (Drive id, local-fixture id, …). */
  id: string;
  /** "drive" | "local-fixture" | "uploaded". */
  source: "drive" | "local-fixture" | "uploaded";
  /** Display name (`Resume - Wasif.pdf`). */
  name: string;
  /** MIME type. */
  mimeType: string;
  /** Optional web link the operator can open. */
  webViewLink: string | null;
}

export interface ApplicationEeoFields {
  /** Self-identified gender; "decline" preserves user intent. */
  gender: "woman" | "man" | "nonbinary" | "decline" | null;
  /** Race / ethnicity using site-provided categories where possible. */
  raceEthnicity: string | null;
  /** Veteran status per US EEOC categories. */
  veteranStatus:
    | "protected-veteran"
    | "not-protected-veteran"
    | "decline"
    | null;
  /** Disability status per US EEOC categories. */
  disabilityStatus: "yes" | "no" | "decline" | null;
}

export interface CustomAnswer {
  /** Matches a `JobCustomQuestion.id` from the detail payload. */
  questionId: string;
  label: string;
  /** Stringified answer; arrays collapse to comma-joined strings. */
  value: string;
}

/** Inputs the operator supplies when preparing an application. */
export interface ApplicationPreparationRequest {
  /** `${provider}:${externalId}` — must reference a known listing. */
  jobId: string;
  contact: ApplicantContact;
  /** Reference to the resume document. Null only when explicitly skipped. */
  resume: ApplicationDocumentRef | null;
  /** Reference to the cover letter document, when provided. */
  coverLetter: ApplicationDocumentRef | null;
  workAuthorization: WorkAuthStatus;
  /** Free-form preferred-location string distinct from the contact location. */
  preferredLocation: string | null;
  /** Answers to provider-declared custom questions. */
  customAnswers: CustomAnswer[];
  /** "linkedin", "referral:wasif-friend", "company-website", … */
  source: string | null;
  /** Internal referral name + email if provided. */
  referral: {
    name: string;
    email: string;
  } | null;
  eeo: ApplicationEeoFields | null;
  /** Explicit consent that the operator has reviewed the package. */
  consent: {
    /** Must be true to advance past prepare. */
    reviewed: boolean;
    /** Must be true for any submission step to even be requested. */
    authorizesSubmission: boolean;
  };
}

export type ApplicationPackageState =
  /** Prepared locally; awaiting operator review or approval. */
  | "prepared"
  /** Approval issued, gate pending. */
  | "approval-pending"
  /** Operator denied submission via the approval surface. */
  | "approval-denied"
  /**
   * Fixture-mode terminal: submission stub recorded; no real wire
   * traffic was issued. The legacy state from the pre-ADR-0017 era;
   * still used whenever `JOB_BOARDS_LIVE` is off.
   */
  | "submission-deferred"
  /**
   * Live-mode terminal positive (ADR-0017): real provider POST returned
   * 2xx. The wire outcome rides on `ApplicationSubmissionResponse.wire`.
   */
  | "submitted"
  /**
   * Live-mode terminal negative (ADR-0017): real provider POST failed
   * (non-2xx, network error, or unparseable response). Operator can
   * retry from the rail or focus view.
   */
  | "submission-failed"
  /** Approval expired without decision. */
  | "approval-expired";

export interface ApplicationPackage {
  /** Backend-issued id; opaque to clients. */
  id: string;
  jobId: string;
  provider: JobProviderId;
  /** Snapshot of the listing at prep time — never refetched silently. */
  jobSnapshot: {
    title: string;
    company: string;
    url: string;
  };
  state: ApplicationPackageState;
  /** ISO timestamps. */
  preparedAt: string;
  updatedAt: string;
  /** Approval id once one has been issued. */
  approvalId: string | null;
  /** Audit-entry id created when the package was prepared. */
  preparedAuditId: string;
  /** Audit-entry id for the most recent state transition. */
  lastTransitionAuditId: string;
  /** True when the backend is in dummy/test mode and will not call providers. */
  dummyMode: boolean;
  /** Inputs as supplied. Resume + cover letter remain by-reference. */
  inputs: ApplicationPreparationRequest;
  /** Provider-shaped preview the operator can inspect before approving. */
  providerPreview: {
    /** "greenhouse:application" | "lever:application" | "ashby:application". */
    shape: string;
    /** Human-readable summary lines rendered in the approval surface. */
    summaryLines: string[];
  };
}

export interface ApplicationPackageResponse {
  package: ApplicationPackage;
  /** Non-blocking lint-style warnings (missing resume, no cover letter, …). */
  warnings: string[];
  timestamp: string;
}

export interface ApplicationSubmissionRequest {
  /**
   * Legacy acknowledgement field — retained for backwards
   * compatibility with the pre-ADR-0017 contract shape, but no
   * longer required to be `true`. Live wire submit (ADR-0017) is
   * gated server-side by `JOB_BOARDS_LIVE`, not by this field.
   */
  acknowledgeStub: true;
  /**
   * Optional approval id if one already exists for this package.
   * Retained for backwards compatibility; the ADR-0010 carve-out
   * means most callers omit this.
   */
  approvalId?: string;
}

/**
 * Wire-submit outcome (ADR-0017). Always populated on every
 * submission response; `attempted: false` for the fixture / dummy-
 * mode path where no network call was issued.
 */
export interface ApplicationWireOutcome {
  attempted: boolean;
  provider: JobProviderId | null;
  /** Short opaque label like `"greenhouse:embedded-apply"`. Never includes a token. */
  endpointShape: string | null;
  /** HTTP status on the wire response; `null` when no response was received. */
  httpStatus: number | null;
  /** Short safe-for-display reason. Always set. */
  reason: string;
}

export interface ApplicationSubmissionResponse {
  package: ApplicationPackage;
  /**
   * True iff a real provider POST landed with a 2xx response. False
   * in fixture mode AND on every wire failure (network, non-2xx,
   * unparseable). Inspect `wire` for the diagnostic detail.
   */
  submitted: boolean;
  /** Audit-entry id for the submission attempt. */
  auditId: string;
  /** Why submission completed the way it did. */
  reason: string;
  /** Structured wire-attempt outcome. Never logs raw response bodies. */
  wire: ApplicationWireOutcome;
}

export interface ApplicationsListResponse {
  packages: ApplicationPackage[];
  timestamp: string;
}

// ---- Canonical job model (cross-board dedup) -------------------------

/**
 * Optional compensation range, surfaced when a provider exposes it.
 * Free-form `display` string is what the UI renders; min/max/currency
 * are best-effort structured values when parseable.
 */
export interface JobCompensation {
  display: string;
  min: number | null;
  max: number | null;
  currency: string | null;
  period: "year" | "month" | "hour" | "unknown";
}

/**
 * A per-board sighting of a single real-world posting. A canonical
 * job may have 1..N sightings. The `id` here is the provider-prefixed
 * `JobListing.id` (`greenhouse:gh-447...`) — preserved so the existing
 * provider-detail / candidate-package routes still work.
 */
export interface JobSourceRef {
  provider: JobProviderId;
  externalId: string;
  jobId: string;
  url: string;
  fixture: boolean;
  applyUrl: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /**
   * Last-known reachability of `url` as determined by the backend's
   * best-effort HEAD probe. `null` when the URL has not yet been
   * checked (cold start, recently discovered, or fixture row — the
   * validator never probes fixtures). `false` when the most recent
   * probe returned a non-2xx/3xx status or timed out. The frontend
   * uses this to suppress an "Open original posting" link rather
   * than render a known-broken URL.
   */
  urlValid: boolean | null;
}

/**
 * Cross-board canonical job. A single real-world posting collapsed
 * across Greenhouse / Lever / Ashby. The dedup hash is derived from
 * a normalized (company, title, location) tuple — see
 * services/jobs/canonical.ts.
 */
export interface CanonicalJob {
  id: string;
  canonicalHash: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  team: string | null;
  employmentType: string | null;
  compensation: JobCompensation | null;
  summary: string;
  /** All board sightings, in first-seen order. */
  sources: JobSourceRef[];
  /** Provider whose listing seeded this canonical job. */
  primaryProvider: JobProviderId;
  /** Canonical apply URL — the primary provider's URL. */
  primaryUrl: string;
  postedAt: string | null;
  discoveredAt: string;
  updatedAt: string;
}

/**
 * Cross-cutting UI status for an apply attempt. Distinct from
 * `ApplicationPackageState`, which is the narrower internal state
 * machine for the approval-and-audit flow. The frontend renders this.
 */
export type JobApplicationStatus =
  /** No record exists; default for fresh canonical jobs. */
  | "available"
  /** Backend-side claim taken; work in progress. */
  | "applying"
  /** Submission fully staged — terminal positive outcome in this slice. */
  | "applied"
  /** Operator must intervene (missing field, denied approval, …). */
  | "needs_user_review"
  /**
   * Driver hit a CAPTCHA / login wall / MFA prompt mid-apply. Honest
   * surface for ADR-0018's browser-driver path: the row is paused with
   * a concrete blocker the operator must resolve manually.
   */
  | "needs_user_action"
  /** Unrecoverable error path. */
  | "failed"
  /** Deduplicated against a prior attempt; rarely surfaced. */
  | "skipped_duplicate";

/**
 * Stage in the one-click apply flow. Names map to the operator-facing
 * UI copy: "Opening application", "Filling form", etc.
 *
 *   preparing       — backend has accepted the click, validating prereqs.
 *   resolving_resume — looking up the resume on Drive (or applying the
 *                     operator override).
 *   packaging       — building the provider-shaped application package.
 *   submitting      — staging the submission with the audit log.
 *   submitted       — terminal positive: submission reached the
 *                     configured apply path.
 *   needs_review    — terminal: backend cannot proceed without operator help.
 *   failed          — terminal negative.
 *   uncertain       — terminal: backend can neither confirm nor deny.
 */
export type ApplicationProgressStage =
  | "preparing"
  | "resolving_resume"
  | "packaging"
  /** Browser navigated to a posting URL (ADR-0018). */
  | "navigating"
  /** Browser discovered the application form and is filling fields. */
  | "filling_form"
  /**
   * LLM drafted a free-text answer for a discovered question. Emitted
   * ahead of the field-fill it produces so the operator sees drafts
   * arrive in the live log before the confirm-and-send gate.
   */
  | "drafting_answer"
  /** Browser is attaching the resume / cover letter. */
  | "uploading_documents"
  | "submitting"
  | "submitted"
  | "needs_review"
  /** Terminal: CAPTCHA / anti-bot challenge blocked the apply. */
  | "captcha_blocked"
  /** Terminal: login wall or MFA prompt blocked the apply. */
  | "auth_blocked"
  | "failed"
  | "uncertain";

export type ApplicationProgressStatus =
  /** Step has finished successfully. Synonym of `passed`. */
  | "done"
  /** Step has finished successfully (used by the field-level runner). */
  | "passed"
  /** Step is currently running. UI animates this row. Synonym of `active`. */
  | "running"
  /** Step is currently running. */
  | "active"
  /** Step has not yet started. */
  | "pending"
  /** Step was reached and produced a terminal failure. */
  | "failed"
  /** Step was intentionally bypassed. */
  | "skipped"
  /** Step needs Wasif to provide input before it can proceed. */
  | "requires_user_input"
  /** Step was reached and produced an uncertain outcome. */
  | "uncertain";

export interface ApplicationProgressStep {
  stage: ApplicationProgressStage;
  /** Short human-readable label rendered next to the indicator. */
  label: string;
  status: ApplicationProgressStatus;
  /** ISO timestamp the step transitioned into its current status. */
  at: string;
  /** Optional short safe-for-display note. Never logged into audit. */
  note?: string;
  /**
   * Optional structured detail for field-level steps (executor view).
   * `kind: "field"` carries a label and a display value the operator
   * sees in the live application log ("Entering email: w•••@gmail.com").
   * `kind: "action"` is a non-field stage (validation, redirect, etc.).
   */
  detail?: ApplicationStepDetail;
}

export type ApplicationStepDetail =
  | {
      kind: "field";
      /** Stable id derived from the provider's field name. */
      fieldId: string;
      /** Operator-facing label (e.g. "First name"). */
      fieldLabel: string;
      /** Safe-for-display value (masked where appropriate). */
      displayValue: string;
      /** True when the executor masked the value before recording. */
      redacted: boolean;
    }
  | {
      kind: "action";
      /** Stable id (e.g. "validate-server-response", "attach-resume"). */
      actionId: string;
    }
  | {
      /**
       * Browser-driver event (ADR-0018). Carries the URL host the driver
       * was operating against and a structured event id. The optional
       * `selector` carries the matched DOM selector for CAPTCHA / auth
       * blocks so the operator can see exactly what was detected. Raw
       * DOM bodies and field values never appear here.
       */
      kind: "browser";
      eventId: string;
      urlHost: string;
      selector?: string;
    };

/**
 * Outcome of the post-submit validation layer. Always honest:
 *
 *   - `verified`   — strong, externally-checkable signal of success
 *                    (a confirmation email matched, or a future
 *                    per-provider+account ADR returned a 200 with an
 *                    application id).
 *   - `unverified` — submission staged but no confirmation evidence
 *                    yet. UI says "Submitted but unverified."
 *   - `deferred`   — a verification channel was unavailable; the UI
 *                    must not claim confirmation.
 *   - `failed`     — execution produced a terminal error.
 *   - `unsupported`— validator unable to run (e.g. Gmail not connected).
 */
export type ApplicationValidationOutcome =
  | "verified"
  | "unverified"
  | "deferred"
  | "failed"
  | "unsupported";

export interface ApplicationValidationResult {
  outcome: ApplicationValidationOutcome;
  /** Short, safe-for-display reason. Always set. */
  reason: string;
  /** Where the verifier looked. Used by the UI to show which channels ran. */
  channelsChecked: ApplicationValidationChannel[];
  /** Optional matched evidence (e.g. confirmation email subject). */
  evidence: ApplicationValidationEvidence | null;
  /** ISO timestamp the validator produced this result. */
  at: string;
}

export type ApplicationValidationChannel =
  | "wire-level-submit"
  | "gmail-confirmation"
  /** Browser observed a confirmation page after submit (ADR-0018). */
  | "confirmation-page"
  | "provider-callback";

export interface ApplicationValidationEvidence {
  channel: ApplicationValidationChannel;
  /** Short headline ("Confirmation: Your application to Anthropic"). */
  headline: string;
  /** Optional ISO timestamp of the evidence (e.g. when the email arrived). */
  observedAt: string | null;
  /** Optional external id (provider's application id, Gmail message id). */
  externalId: string | null;
}

/**
 * Durable record of a single apply attempt against a canonical job.
 * One row per canonical_job_id (DB-level uniqueness). The same fields
 * present in `ApplicationPackage` remain available under `package`
 * for the approval and audit flows that already speak that shape.
 */
export interface ApplicationRecord {
  id: string;
  canonicalJobId: string;
  canonicalJob: CanonicalJob;
  status: JobApplicationStatus;
  /** Reason surfaced to the UI when status ∈ {failed, needs_user_review}. */
  statusReason: string | null;
  /** Snapshot at attempt time — never refetched silently. */
  package: ApplicationPackage;
  /** Approval id when one is active. */
  approvalId: string | null;
  /** Idempotency key the apply call submitted (or backend-issued). */
  idempotencyKey: string;
  /**
   * Ordered list of progress steps the backend recorded as it executed
   * the apply flow. Persisted with the row so the UI can replay the
   * progression after a refresh. Empty for `needs_user_review` rows
   * created without ever entering the submit flow.
   */
  progressSteps: ApplicationProgressStep[];
  /**
   * Final post-submit validation result. Set once the runner has
   * either confirmed or failed to confirm the submission. Null until
   * the runner reaches its validation stage; the UI shows
   * "Submitted but unverified" until this populates.
   */
  validation: ApplicationValidationResult | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/**
 * Compensation fit tier from the salary normaliser. Public so the UI
 * can render a chip without hand-coding the bucket strings.
 */
export type CompensationFit =
  | "confirmed_above_target"
  | "likely_above_target"
  | "unknown_salary_but_plausible"
  | "unknown_salary"
  | "below_target"
  | "clearly_too_low";

export type CompensationConfidence =
  | "explicit_high"
  | "explicit_low"
  | "unknown_but_likely_high"
  | "unknown_and_unclear"
  | "reject_low";

/**
 * Location classification. GTA-only for hybrid/on-site; remote
 * acceptable worldwide with Canada/USA preferred.
 */
export type LocationFit =
  | "remote_preferred"
  | "remote_acceptable"
  | "gta_hybrid_or_onsite"
  | "location_unclear"
  | "non_gta_onsite_reject";

export type LocationCategory =
  | "gta_commutable"
  | "canada_remote"
  | "usa_remote"
  | "north_america_remote"
  | "global_remote"
  | "restricted_remote"
  | "invalid_location";

/** Match tier the rail card colours itself with. */
export type JobMatchTier = "bullseye" | "strong" | "good" | "weak" | "reject";

export interface JobCompensationVerdict {
  fit: CompensationFit;
  cadUpperPerYear: number | null;
  cadMidpointPerYear: number | null;
  sourceCurrency: string | null;
  sourcePeriod: JobCompensation["period"];
  confidence: CompensationConfidence;
  reasoning: string;
}

export interface JobLocationVerdict {
  fit: LocationFit;
  category: LocationCategory;
  isRemote: boolean;
  inGta: boolean;
  reasoning: string;
}

/**
 * Structured score attached to every canonical job in the available
 * feed. The ranking engine produces this; the frontend renders it as a
 * tier chip, a list of tags, and a short summary.
 */
export interface JobMatchScore {
  score: number;
  tier: JobMatchTier;
  summary: string;
  reasons: string[];
  concerns: string[];
  tags: string[];
  seniorityMatch: number;
  geographyMatch: number;
  compensationMatch: number;
  skillMatch: number;
  leadershipMatch: number;
  reasonForInclusion: string | null;
  reasonForExclusion: string | null;
  compensation: JobCompensationVerdict;
  location: JobLocationVerdict;
}

/**
 * Canonical job plus the structured profile-aware match score. Keeps
 * every existing CanonicalJob field intact so unranked consumers can
 * ignore `match`.
 */
export interface ScoredCanonicalJob extends CanonicalJob {
  match: JobMatchScore;
}

export interface AvailableJobsResponse {
  /**
   * Canonical jobs not yet applied to (and not in a non-terminal apply
   * state). Always cross-board-deduplicated. Excludes jobs Wasif
   * dismissed via "not interested" (ADR-0013). Each row carries a
   * profile-aware `match` score; the array is sorted descending by
   * score with `reject`-tier rows filtered out by default. Display
   * eligibility is intentionally separate from apply pacing; successful
   * applications do not cap how many other visible roles from the same
   * company can be inspected.
   */
  jobs: ScoredCanonicalJob[];
  /** True iff at least one provider was successfully refreshed this call. */
  liveFetchUsed: boolean;
  /** Per-source-level status the UI can show as small badges. */
  providers: JobProviderStatus[];
  /** Total before applied-filter; useful for "X hidden — applied" copy. */
  discoveredCount: number;
  /** Number of canonical jobs hidden because Wasif already applied. */
  appliedCount: number;
  /** Number of canonical jobs hidden because Wasif dismissed them. */
  dismissedCount: number;
  /**
   * Number of canonical jobs hidden because a standing rule
   * (e.g. "block all from Company X") matched (ADR-0014).
   */
  standingRuleSuppressedCount: number;
  /**
   * Deprecated: display no longer applies a per-company recommendation
   * budget. Kept for backwards-compatible clients and normally 0.
   */
  companyCapSuppressedCount?: number;
  /** Number of live postings hidden because the provider age exceeded policy. */
  staleSuppressedCount?: number;
  /**
   * Number of canonical jobs hidden because the ranking engine
   * produced a `reject` tier (junior, far-below-target comp, non-GTA
   * on-site, …).
   */
  rankRejectedCount: number;
  /** Target pool size the UI should treat as healthy when enough jobs exist. */
  targetMinimumJobs?: number;
  timestamp: string;
}

export interface ApplyCanonicalRequest {
  /**
   * Optional idempotency key. When the same key is passed twice with
   * the same canonical_job_id, the second call returns the existing
   * record instead of creating a new attempt. The backend also enforces
   * one-attempt-per-canonical-job via a DB unique constraint, so this
   * key is primarily for client-side retry safety.
   */
  idempotencyKey?: string;
  /**
   * Operator-supplied override of the auto-resolved resume. When
   * omitted the backend uses the best-detected Drive resume.
   */
  resume?: ApplicationDocumentRef | null;
}

export interface ApplyCanonicalResponse {
  record: ApplicationRecord;
  /** True iff this call created the record (vs returning an existing one). */
  created: boolean;
  /** Non-blocking warnings (no resume, missing required fields, …). */
  warnings: string[];
  /** Reason a non-terminal status was returned. */
  reason: string;
  timestamp: string;
}

export interface ApplicationRecordsResponse {
  records: ApplicationRecord[];
  timestamp: string;
}

// ---- Dismissed jobs (ADR-0013, "not interested") ---------------------

/**
 * Minimal label snapshot kept on the dismissal row so the history view
 * still renders something useful when the underlying canonical row has
 * been pruned (e.g. a provider stopped surfacing the posting).
 */
export interface DismissedJobSnapshot {
  title: string;
  company: string;
  location: string;
  primaryUrl: string;
}

/**
 * Durable "not interested" marker for a canonical job.
 *
 *   - `canonicalJob` is the live row when still present in the canonical
 *     store. `null` after the underlying posting has rotated out — the
 *     `snapshot` is the rendering fallback.
 *   - `canonicalHash` mirrors `CanonicalJob.canonicalHash` so a re-
 *     discovered duplicate (different provider, same identity) stays
 *     suppressed without requiring the canonical row id to be stable.
 *   - `reason` is operator-supplied free text, bounded server-side.
 */
export interface DismissedJob {
  id: string;
  canonicalJobId: string;
  canonicalHash: string;
  canonicalJob: CanonicalJob | null;
  snapshot: DismissedJobSnapshot;
  reason: string | null;
  dismissedAt: string;
}

export interface JobDismissRequest {
  /** Optional free-form reason. Capped server-side at 280 chars. */
  reason?: string | null;
}

export interface JobDismissResponse {
  dismissal: DismissedJob;
  /** Audit-entry id for the dismissal. */
  auditId: string;
  timestamp: string;
}

export interface JobRestoreResponse {
  /** Canonical job id that was restored. */
  canonicalJobId: string;
  /**
   * True iff the canonical job is still present in the canonical store
   * (i.e. the restore will let it reappear in the active feed). False
   * when the underlying posting has been pruned upstream — the audit
   * trail of the dismissal is still removed, but the row will not
   * resurface until the provider re-publishes the posting.
   */
  reappearsInFeed: boolean;
  /** Audit-entry id for the restore. */
  auditId: string;
  timestamp: string;
}

export interface DismissedJobsResponse {
  dismissals: DismissedJob[];
  timestamp: string;
}

// ---- Standing dismiss rules (ADR-0014) -------------------------------

/**
 * Currently the only supported kind is `"company"`, matched against
 * the normalized canonical company string (the same normalization the
 * cross-board dedup hash uses, so `"Acme, Inc."` and `"Acme"` collapse
 * to one rule). Extending the union requires an ADR.
 */
export type DismissRuleKind = "company";

/**
 * Durable "block all from X" rule for the active feed. Read-time
 * filter only — removing a rule lets the matching canonical rows
 * reappear immediately (no synthetic dismissals to clean up).
 */
export interface StandingDismissRule {
  id: string;
  kind: DismissRuleKind;
  /** Normalized form used for matching. Lowercase, stripped of suffixes. */
  matchValue: string;
  /** Original casing for the history view. Never used for matching. */
  displayValue: string;
  /** Optional free-form reason; bounded server-side to 280 chars. */
  reason: string | null;
  createdAt: string;
}

export interface CreateStandingDismissRuleRequest {
  kind: DismissRuleKind;
  /** Operator-supplied value. Normalized server-side. */
  value: string;
  reason?: string | null;
}

export interface CreateStandingDismissRuleResponse {
  rule: StandingDismissRule;
  /**
   * True iff this call created a fresh row; false when an equivalent
   * rule already existed (idempotent create).
   */
  created: boolean;
  /** Audit-entry id for the create. */
  auditId: string;
  /** Number of canonical jobs currently active that this rule will hide. */
  matchedActiveJobs: number;
  timestamp: string;
}

export interface DeleteStandingDismissRuleResponse {
  ruleId: string;
  /** Audit-entry id for the delete. */
  auditId: string;
  timestamp: string;
}

export interface StandingDismissRulesResponse {
  rules: StandingDismissRule[];
  timestamp: string;
}

// ---- Candidate package (apply-flow review) ---------------------------

/**
 * Server-built draft a user can review and edit before calling
 * `/applications/prepare`. Contains the auto-resolved Wasif profile
 * plus a best-effort resume reference from Drive (when authorized).
 * The frontend's "Apply" button asks for this first so the review
 * screen has something concrete to show; it is NOT a prepared
 * package and never reaches a third party.
 */
export interface CandidatePackageResponse {
  jobId: string;
  job: JobDetail;
  /** Recommended `prepare` request body — frontend may edit before submit. */
  recommendedPreparation: ApplicationPreparationRequest;
  /** Document refs detected in Drive that look like resumes. */
  resumeCandidates: ApplicationDocumentRef[];
  /** True iff Drive was actually queried (vs disconnected). */
  driveLookupAttempted: boolean;
  /** Reason Drive was skipped, when applicable. */
  driveLookupNote: string;
  /** Missing required answers (e.g. unanswered required custom questions). */
  missingRequiredFields: string[];
  /** Whether this slice's submission stays in test/handoff mode. */
  testMode: boolean;
  /** One-line summary of what submission will do (handoff vs real). */
  submissionMode:
    | "handoff-only"      // CLAUDE.md §12 — never POSTs; user submits manually
    | "test-mode"         // future sandbox mode (not enabled in this slice)
    | "live";             // future authorized provider+account pairing
  timestamp: string;
}
