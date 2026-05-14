import { randomUUID } from "node:crypto";
import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPackageResponse,
  ApplicationPackageState,
  ApplicationPreparationRequest,
  ApplicationRecord,
  ApplicationRecordsResponse,
  ApplicationSubmissionResponse,
  ApplyCanonicalRequest,
  ApplyCanonicalResponse,
  AvailableJobsResponse,
  CanonicalJob,
  CandidatePackageResponse,
  JobDetail,
  JobDetailResponse,
  JobListing,
  JobListingsResponse,
  JobProviderId,
  JobProviderStatus,
  JobProviderStatusResponse,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import type { DatabaseHandle } from "../db/index.js";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../errors.js";
import {
  AshbyProvider,
  GreenhouseProvider,
  LeverProvider,
  type JobProvider,
  type ProviderConfig,
} from "../providers/jobs/index.js";

import type { ApprovalsService } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import type { GoogleService } from "./google.js";
import { ApplicationAttemptRepository } from "./jobs/application-attempts.js";
import { CanonicalJobRepository } from "./jobs/canonical.js";
import { JobDiscoveryService } from "./jobs/discovery.js";
import { authorize } from "./permissions.js";

/**
 * Jobs service — fixture-first, read-only providers + local-only
 * application preparation + an approval-gated submission stub.
 *
 * Contract (docs/integrations/job-boards.md + ADR-0005):
 *   - Providers never write. Live mode only hits public board APIs.
 *   - Application prepare is purely local; it never reaches a third
 *     party. It produces an inspectable package + a warnings list.
 *   - Submission ALWAYS requires a fresh approval (high-risk per
 *     services/permissions.ts) AND, even on grant, this slice never
 *     performs a real provider POST — root CLAUDE.md §12 still blocks
 *     "applying to jobs". On grant the package transitions to
 *     `submission-deferred` and an audit entry is recorded.
 *
 * Foundation slice storage:
 *   - In-memory map of application packages. Not durable across
 *     restarts. Acceptable because nothing here leaves the process.
 */
export class JobsService {
  private readonly providers: Map<JobProviderId, JobProvider>;
  private readonly packages = new Map<string, ApplicationPackage>();
  private readonly google: GoogleService | null;
  private readonly canonical: CanonicalJobRepository;
  private readonly attempts: ApplicationAttemptRepository;
  private readonly discovery: JobDiscoveryService;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    private readonly approvals: ApprovalsService,
    private readonly db: DatabaseHandle,
    overrides: {
      providers?: Partial<Record<JobProviderId, JobProvider>>;
      /** Optional Google service used for Drive resume lookup. */
      google?: GoogleService;
    } = {},
  ) {
    this.google = overrides.google ?? null;
    const mode = config.jobs.liveFetch ? "live" : "fixture";
    const timeoutMs = config.jobs.timeoutMs;
    const ghCfg: ProviderConfig = {
      mode,
      liveBoardSlug: config.jobs.greenhouseBoard,
      timeoutMs,
    };
    const lvCfg: ProviderConfig = {
      mode,
      liveBoardSlug: config.jobs.leverCompany,
      timeoutMs,
    };
    const ashCfg: ProviderConfig = {
      mode,
      liveBoardSlug: config.jobs.ashbyOrg,
      timeoutMs,
    };
    this.providers = new Map<JobProviderId, JobProvider>([
      ["greenhouse", overrides.providers?.greenhouse ?? new GreenhouseProvider(ghCfg)],
      ["lever", overrides.providers?.lever ?? new LeverProvider(lvCfg)],
      ["ashby", overrides.providers?.ashby ?? new AshbyProvider(ashCfg)],
    ]);
    this.canonical = new CanonicalJobRepository(db);
    this.attempts = new ApplicationAttemptRepository(db, this.canonical);
    this.discovery = new JobDiscoveryService(
      this.providers as Map<string, JobProvider>,
      this.canonical,
      audit,
    );
  }

  // ---- Registry helpers (for IntegrationsRegistry) -------------------

  providerCount(): number {
    return this.providers.size;
  }

  liveModeEnabled(): boolean {
    return this.config.jobs.liveFetch;
  }

  // ---- Status ---------------------------------------------------------

  async status(): Promise<JobProviderStatusResponse> {
    this.allow("jobs.providers.status");
    const providers: JobProviderStatus[] = [];
    for (const provider of this.providers.values()) {
      const { state, notes } = await provider.describeState();
      providers.push({
        id: provider.id,
        displayName: provider.displayName,
        state,
        mode: provider.mode,
        liveBoardSlug: provider.liveBoardSlug,
        notes,
        listingsAuthorized: true,
        submissionsAuthorized: false,
      });
    }
    const anyReady = providers.some(
      (p) => p.state === "ready" || p.state === "fixture-only",
    );
    this.audit.append({
      actor: "backend.services.jobs",
      actionClass: "jobs.providers.status",
      riskClass: "low",
      reversibility: "reversible",
      target: "jobs:providers",
      outcome: "success",
      detail: {
        providerCount: providers.length,
        liveMode: this.config.jobs.liveFetch,
      },
    });
    return {
      providers,
      anyReady,
      timestamp: new Date().toISOString(),
    };
  }

  // ---- Listings -------------------------------------------------------

  /**
   * Sample listings for the home page: one card per provider.
   * `perProvider` caps how many listings each provider may return
   * (default 1). The frontend wires this to a small fixed limit so
   * the home page is never overwhelmed.
   */
  async sampleListings(perProvider = 1): Promise<JobListingsResponse> {
    this.allow("jobs.listings.read");
    const limit = clamp(perProvider, 1, 10);
    const all: JobListing[] = [];
    let liveFetchUsed = false;
    for (const provider of this.providers.values()) {
      const { listings, liveFetchUsed: live, fetchNote } = await provider.listJobs(limit);
      if (live) liveFetchUsed = true;
      this.audit.append({
        actor: `backend.services.jobs.${provider.id}`,
        actionClass: "jobs.listings.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `jobs:${provider.id}`,
        outcome: "success",
        detail: {
          mode: provider.mode,
          live,
          requested: limit,
          returned: listings.length,
          note: fetchNote,
        },
      });
      all.push(...listings.slice(0, limit));
    }
    return {
      listings: all,
      liveFetchUsed,
      timestamp: new Date().toISOString(),
    };
  }

  // ---- Detail ---------------------------------------------------------

  async jobDetail(jobId: string): Promise<JobDetailResponse> {
    this.allow("jobs.detail.read");
    const { provider, externalId } = parseJobId(jobId);
    const p = this.providers.get(provider);
    if (!p) {
      throw new NotFoundError(`Unknown provider "${provider}".`);
    }
    const result = await p.getJob(externalId);
    this.audit.append({
      actor: `backend.services.jobs.${provider}`,
      actionClass: "jobs.detail.read",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:${provider}:${externalId}`,
      outcome: result ? "success" : "failure",
      detail: {
        mode: p.mode,
        live: Boolean(result?.liveFetchUsed),
        note: result?.fetchNote ?? "not_found",
      },
    });
    if (!result) {
      throw new NotFoundError(`Job "${jobId}" not found.`);
    }
    return { job: result.detail, timestamp: new Date().toISOString() };
  }

  // ---- Candidate package (review screen) -----------------------------

  /**
   * Assemble a candidate package the operator can review before
   * calling /applications/prepare. Pulls:
   *   - the job detail (via the same provider seam used by /api/jobs/:id)
   *   - the configured Wasif profile from AppConfig.applicant
   *   - best-effort resume candidates from Drive (when authorized)
   *
   * Never reaches a third-party for write. The frontend can edit
   * the returned `recommendedPreparation` before posting it to
   * /applications/prepare.
   */
  async buildCandidatePackage(jobId: string): Promise<CandidatePackageResponse> {
    this.allow("jobs.candidate.assemble");
    const { provider, externalId } = parseJobId(jobId);
    const p = this.providers.get(provider);
    if (!p) throw new NotFoundError(`Unknown provider "${provider}".`);
    const detail = await p.getJob(externalId);
    if (!detail) throw new NotFoundError(`Job "${jobId}" not found.`);
    const job: JobDetail = detail.detail;

    const driveLookup = this.google
      ? await this.google.findResumeCandidates(this.config.applicant.resumeNameHint)
      : { items: [], note: "Drive lookup not available.", attempted: false };

    const resumeCandidates: ApplicationDocumentRef[] = driveLookup.items.map((f) => ({
      id: f.id,
      source: "drive",
      name: f.name,
      mimeType: f.mimeType,
      webViewLink: f.webViewLink,
    }));
    const fallbackResume: ApplicationDocumentRef | null = resumeCandidates[0] ?? null;

    const profile = this.config.applicant;
    const customAnswers = job.customQuestions
      .filter((q) => q.required)
      .map((q) => ({
        questionId: q.id,
        label: q.label,
        value: "",
      }));
    const missingRequiredFields: string[] = [];
    if (!fallbackResume) missingRequiredFields.push("resume");
    for (const q of job.customQuestions) {
      if (q.required) missingRequiredFields.push(`custom:${q.label}`);
    }

    const recommendedPreparation: ApplicationPreparationRequest = {
      jobId,
      contact: {
        firstName: profile.firstName,
        lastName: profile.lastName,
        email: profile.email,
        phone: profile.phone,
        location: profile.location,
        linkedinUrl: profile.linkedinUrl,
        portfolioUrl: profile.portfolioUrl,
        githubUrl: profile.githubUrl,
      },
      resume: fallbackResume,
      coverLetter: null,
      workAuthorization: "decline-to-state",
      preferredLocation: null,
      customAnswers,
      source: "waz",
      referral: null,
      eeo: null,
      consent: {
        reviewed: false,
        authorizesSubmission: false,
      },
    };

    this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.candidate.assemble",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:${provider}:${externalId}`,
      outcome: "success",
      detail: {
        provider,
        externalId,
        resumeCandidateCount: resumeCandidates.length,
        driveAttempted: driveLookup.attempted,
        missingFieldCount: missingRequiredFields.length,
      },
    });

    return {
      jobId,
      job,
      recommendedPreparation,
      resumeCandidates,
      driveLookupAttempted: driveLookup.attempted,
      driveLookupNote: driveLookup.note,
      missingRequiredFields,
      testMode: !this.config.jobs.submissionsAuthorized,
      submissionMode: "handoff-only",
      timestamp: new Date().toISOString(),
    };
  }

  // ---- Application package -------------------------------------------

  async prepareApplication(
    input: ApplicationPreparationRequest,
  ): Promise<ApplicationPackageResponse> {
    this.allow("jobs.application.prepare");
    const validation = validatePrepareInput(input);
    if (validation.errors.length > 0) {
      throw new ValidationError(validation.errors[0]!, { issues: validation.errors });
    }
    const { provider, externalId } = parseJobId(input.jobId);
    const p = this.providers.get(provider);
    if (!p) throw new NotFoundError(`Unknown provider "${provider}".`);

    const detail = await p.getJob(externalId);
    if (!detail) throw new NotFoundError(`Job "${input.jobId}" not found.`);

    const preview = buildProviderPreview(provider, detail.detail.title, input);
    const id = `app-${randomUUID()}`;
    const now = new Date().toISOString();
    const auditEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.prepare",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:${provider}:${externalId}`,
      outcome: "success",
      detail: {
        appId: id,
        dummyMode: !this.config.jobs.submissionsAuthorized,
        hasResume: input.resume !== null,
        hasCoverLetter: input.coverLetter !== null,
        customAnswerCount: input.customAnswers.length,
      },
    });
    const pkg: ApplicationPackage = {
      id,
      jobId: input.jobId,
      provider,
      jobSnapshot: {
        title: detail.detail.title,
        company: detail.detail.company,
        url: detail.detail.url,
      },
      state: "prepared",
      preparedAt: now,
      updatedAt: now,
      approvalId: null,
      preparedAuditId: auditEntry.id,
      lastTransitionAuditId: auditEntry.id,
      dummyMode: !this.config.jobs.submissionsAuthorized,
      inputs: input,
      providerPreview: preview,
    };
    this.packages.set(id, pkg);
    return {
      package: pkg,
      warnings: validation.warnings,
      timestamp: now,
    };
  }

  listPackages(): ApplicationPackage[] {
    return [...this.packages.values()].sort((a, b) =>
      b.preparedAt.localeCompare(a.preparedAt),
    );
  }

  getPackage(id: string): ApplicationPackage | null {
    return this.packages.get(id) ?? null;
  }

  /**
   * Stage a prepared application. Per ADR-0010 this is **low-risk and
   * does NOT require a fresh approval** — the operator's apply click is
   * the consent. The real third-party POST is still §12-deferred at
   * code level; this method records the deferral and emits a
   * `submission-deferred` audit entry exactly as the previous
   * approval-granted path did.
   *
   * `approvalId` is accepted for backward-compatibility with the
   * pre-ADR-0010 contract shape but is no longer required and no
   * longer creates an approval. Callers SHOULD omit it.
   */
  async submitApplication(
    appId: string,
    _approvalId?: string | undefined,
  ): Promise<ApplicationSubmissionResponse> {
    this.allow("jobs.application.submit");
    const pkg = this.packages.get(appId);
    if (!pkg) throw new NotFoundError(`Application "${appId}" not found.`);
    if (!pkg.inputs.consent.authorizesSubmission) {
      throw new ForbiddenError(
        "Application package is missing consent.authorizesSubmission=true.",
      );
    }
    // §12 floor: never POST to a provider. Record the deferral.
    const reason =
      "Submission staged: root CLAUDE.md §12 still blocks the real " +
      "third-party POST. ADR-0010 lifted the approval gate on this " +
      "flow but the wire-traffic block remains until a per-provider " +
      "ADR authorizes a specific provider+account pairing.";

    // pkg.jobId already includes the provider prefix
    // (e.g. "lever:lv-..."), so the canonical audit target is
    // `jobs:${pkg.jobId}` — matches the listing/detail format above.
    const submitTarget = `jobs:${pkg.jobId}`;

    const transitionEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.submit",
      riskClass: "low",
      reversibility: "irreversible",
      target: submitTarget,
      outcome: "partial",
      detail: {
        appId: pkg.id,
        stage: "submission_deferred",
        dummyMode: pkg.dummyMode,
        reason,
      },
    });
    const next = this.updatePackage(pkg.id, {
      state: "submission-deferred",
      updatedAt: new Date().toISOString(),
      lastTransitionAuditId: transitionEntry.id,
    });
    return {
      package: next,
      submitted: false,
      auditId: transitionEntry.id,
      reason,
    };
  }

  // ---- Available-jobs feed (canonical + dedup) -----------------------

  /**
   * Unified, cross-board-deduplicated job list for the home page.
   *
   * Refreshes the canonical store from every provider (read-only), then
   * returns canonical rows that have no live application attempt.
   * The "live" set is computed by `ApplicationAttemptRepository
   * .liveCanonicalJobIds()` — applied + applying + needs_user_review
   * stay hidden; failed jobs reappear so they can be retried.
   */
  async listAvailableJobs(perProvider = 5): Promise<AvailableJobsResponse> {
    this.allow("jobs.available.read");
    const refresh = await this.discovery.refreshAll(perProvider);
    const excluded = this.attempts.liveCanonicalJobIds();
    const available = this.canonical.listAvailable(excluded);
    return {
      jobs: available,
      liveFetchUsed: refresh.liveFetchUsed,
      providers: refresh.providerStatus,
      discoveredCount: refresh.fetched,
      appliedCount: excluded.size,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * One-click apply against a canonical job (ADR-0010). Idempotent at
   * the DB layer: a `UNIQUE(canonical_job_id)` constraint guarantees
   * at most one live record per canonical job, regardless of how many
   * concurrent callers race the endpoint.
   *
   * Flow:
   *   1. Re-read the canonical job; 404 if missing.
   *   2. Short-circuit if a record already exists for this canonical
   *      job (or idempotency key).
   *   3. Validate prerequisites (resume + applicant email). Missing
   *      → durable `needs_user_review` row carrying the reason.
   *   4. Build the per-provider preparation input (primary sighting
   *      wins), prepare the package, atomically claim the durable row.
   *   5. Stage the submission via `submitApplication` (no approval
   *      gate per ADR-0010; the real third-party POST stays §12-
   *      deferred at code level).
   *   6. Persist `status: "applied"` and return.
   */
  async applyCanonical(
    canonicalJobId: string,
    request: ApplyCanonicalRequest,
  ): Promise<ApplyCanonicalResponse> {
    this.allow("jobs.application.apply");
    const canonical = this.canonical.read(canonicalJobId);
    if (!canonical) {
      throw new NotFoundError(`Canonical job "${canonicalJobId}" not found.`);
    }
    const idempotencyKey =
      request.idempotencyKey?.trim() ||
      `apply:${canonicalJobId}`;

    const existing =
      this.attempts.findByIdempotencyKey(idempotencyKey) ??
      this.attempts.findByCanonical(canonicalJobId);
    if (existing) {
      const driven = this.shortCircuitExisting(existing);
      return {
        record: driven.record,
        created: false,
        warnings: [],
        reason: driven.reason,
        timestamp: new Date().toISOString(),
      };
    }

    const primarySource = canonical.sources[0];
    if (!primarySource) {
      throw new ValidationError(
        `Canonical job "${canonicalJobId}" has no provider sighting.`,
      );
    }

    // Resume lookup + validation. Missing data → durable
    // needs_user_review record (the apply click still produces a row
    // so the UI can show what to fix).
    const resume = await this.resolveResumeRef(request.resume);
    const profile = this.config.applicant;
    const missing: string[] = [];
    if (!profile.email) missing.push("applicant email");
    if (!resume) missing.push("resume");

    if (missing.length > 0) {
      const claim = this.claimNeedsReview(
        canonical,
        primarySource,
        idempotencyKey,
        `Missing required application data: ${missing.join(", ")}.`,
      );
      return {
        record: claim.record,
        created: claim.created,
        warnings: [],
        reason: claim.record.statusReason ?? "Missing required data.",
        timestamp: new Date().toISOString(),
      };
    }

    // Build the prepare input + provider preview, then claim and submit
    // in one go — no operator confirm needed per ADR-0010.
    const prepInput: ApplicationPreparationRequest = {
      jobId: primarySource.jobId,
      contact: {
        firstName: profile.firstName,
        lastName: profile.lastName,
        email: profile.email,
        phone: profile.phone,
        location: profile.location,
        linkedinUrl: profile.linkedinUrl,
        portfolioUrl: profile.portfolioUrl,
        githubUrl: profile.githubUrl,
      },
      resume,
      coverLetter: null,
      workAuthorization: "decline-to-state",
      preferredLocation: null,
      customAnswers: [],
      source: "waz-apply",
      referral: null,
      eeo: null,
      consent: { reviewed: true, authorizesSubmission: true },
    };
    const prepared = await this.prepareApplication(prepInput);
    const claim = this.attempts.claim({
      canonicalJobId,
      sourceProvider: primarySource.provider,
      sourceExternalId: primarySource.externalId,
      sourceJobId: primarySource.jobId,
      package: prepared.package,
      idempotencyKey,
      resumeRef: resume,
    });
    if (!claim.created) {
      // Concurrent click won the race. The winner's row is authoritative;
      // discard our newly-prepared (low-risk dummy) package and return
      // the existing record.
      const driven = this.shortCircuitExisting(claim.record);
      return {
        record: driven.record,
        created: false,
        warnings: prepared.warnings,
        reason: driven.reason,
        timestamp: new Date().toISOString(),
      };
    }
    try {
      const submission = await this.submitApplication(
        prepared.package.id,
        undefined,
      );
      this.attempts.update(claim.record.id, {
        status: "applied",
        packageState: submission.package.state,
        lastTransitionAuditId: submission.auditId,
        preparedAuditId: prepared.package.preparedAuditId,
        completed: true,
      });
      const refreshed = this.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: prepared.warnings,
        reason: submission.reason,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "Apply failed.";
      this.attempts.update(claim.record.id, {
        status: "failed",
        failureReason: reason,
        completed: true,
      });
      const refreshed = this.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: prepared.warnings,
        reason,
        timestamp: new Date().toISOString(),
      };
    }
  }

  listApplicationRecords(): ApplicationRecordsResponse {
    this.allow("jobs.application.records.read");
    return {
      records: this.attempts.listAll(),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Short-circuit an existing record. Per ADR-0010 the apply flow is
   * one-click — there is no approval gate to wait on, so every
   * existing record is already in a terminal state from the operator's
   * perspective. This method just shapes the human-readable reason.
   */
  private shortCircuitExisting(existing: ApplicationRecord): {
    record: ApplicationRecord;
    reason: string;
  } {
    const reason =
      existing.status === "applied"
        ? "Already applied (submission staged — §12-deferred)."
        : existing.status === "failed"
          ? existing.statusReason ?? "Prior attempt failed."
          : existing.status === "needs_user_review"
            ? existing.statusReason ??
              "Application requires user review before resuming."
            : existing.statusReason ?? "Apply already in progress.";
    return { record: existing, reason };
  }

  private claimNeedsReview(
    canonical: CanonicalJob,
    source: CanonicalJob["sources"][number],
    idempotencyKey: string,
    reason: string,
  ): { record: ApplicationRecord; created: boolean } {
    // Make a minimal placeholder package so the durable row carries
    // the same shape every other record does. dummyMode stays true.
    const profile = this.config.applicant;
    const pkg: ApplicationPackage = {
      id: `placeholder-${randomUUID()}`,
      jobId: source.jobId,
      provider: source.provider,
      jobSnapshot: {
        title: canonical.title,
        company: canonical.company,
        url: canonical.primaryUrl,
      },
      state: "prepared",
      preparedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      approvalId: null,
      preparedAuditId: "",
      lastTransitionAuditId: "",
      dummyMode: true,
      inputs: {
        jobId: source.jobId,
        contact: {
          firstName: profile.firstName,
          lastName: profile.lastName,
          email: profile.email,
          phone: profile.phone,
          location: profile.location,
          linkedinUrl: profile.linkedinUrl,
          portfolioUrl: profile.portfolioUrl,
          githubUrl: profile.githubUrl,
        },
        resume: null,
        coverLetter: null,
        workAuthorization: "decline-to-state",
        preferredLocation: null,
        customAnswers: [],
        source: "waz-apply",
        referral: null,
        eeo: null,
        consent: { reviewed: false, authorizesSubmission: false },
      },
      providerPreview: { shape: `${source.provider}:application`, summaryLines: [] },
    };
    const claim = this.attempts.claim({
      canonicalJobId: canonical.id,
      sourceProvider: source.provider,
      sourceExternalId: source.externalId,
      sourceJobId: source.jobId,
      package: pkg,
      idempotencyKey,
      resumeRef: null,
    });
    if (claim.created) {
      this.attempts.update(claim.record.id, {
        status: "needs_user_review",
        needsUserReviewReason: reason,
      });
    }
    const refreshed = this.attempts.get(claim.record.id)!;
    return { record: refreshed, created: claim.created };
  }

  /**
   * Best-effort: detect a Drive resume the apply flow can attach.
   * Returns null when Drive is unavailable or no candidate matches.
   * An operator-supplied ref always wins (the caller can pass one).
   */
  private async resolveResumeRef(
    override: ApplicationDocumentRef | null | undefined,
  ): Promise<ApplicationDocumentRef | null> {
    if (override) return override;
    if (!this.google) return null;
    const lookup = await this.google.findResumeCandidates(
      this.config.applicant.resumeNameHint,
    );
    const first = lookup.items[0];
    if (!first) return null;
    return {
      id: first.id,
      source: "drive",
      name: first.name,
      mimeType: first.mimeType,
      webViewLink: first.webViewLink,
    };
  }

  // ---- Internals ------------------------------------------------------

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision === "deny") {
      throw new ForbiddenError(`Action "${actionClass}" denied: ${outcome.reason}`);
    }
    // 'require-approval' is fine here — the submission flow handles
    // approvals explicitly. Listing/status/detail/prepare are low-risk
    // and return 'allow'.
  }

  private updatePackage(
    id: string,
    patch: Partial<Pick<
      ApplicationPackage,
      "state" | "approvalId" | "updatedAt" | "lastTransitionAuditId"
    >>,
  ): ApplicationPackage {
    const existing = this.packages.get(id);
    if (!existing) throw new NotFoundError(`Application "${id}" not found.`);
    const next: ApplicationPackage = { ...existing, ...patch } as ApplicationPackage;
    this.packages.set(id, next);
    return next;
  }
}

// ---- Helpers ----------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

export function parseJobId(jobId: string): {
  provider: JobProviderId;
  externalId: string;
} {
  const idx = jobId.indexOf(":");
  if (idx < 0) {
    throw new ValidationError(
      'jobId must be of the form "${provider}:${externalId}".',
    );
  }
  const provider = jobId.slice(0, idx);
  const externalId = jobId.slice(idx + 1);
  if (provider !== "greenhouse" && provider !== "lever" && provider !== "ashby") {
    throw new ValidationError(`Unsupported provider "${provider}".`);
  }
  if (externalId.length === 0) {
    throw new ValidationError("jobId is missing the external id segment.");
  }
  return { provider, externalId };
}

function isLikelyUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isLikelyEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validatePrepareInput(
  input: ApplicationPreparationRequest,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input || typeof input !== "object") {
    return { errors: ["request body must be a JSON object"], warnings };
  }
  if (!input.jobId || typeof input.jobId !== "string") {
    errors.push("jobId is required and must be a string");
  }
  const c = input.contact;
  if (!c || typeof c !== "object") {
    errors.push("contact is required");
  } else {
    if (!c.firstName?.trim()) errors.push("contact.firstName is required");
    if (!c.lastName?.trim()) errors.push("contact.lastName is required");
    if (!c.email?.trim() || !isLikelyEmail(c.email)) {
      errors.push("contact.email must be a valid email");
    }
    for (const [field, value] of [
      ["linkedinUrl", c.linkedinUrl],
      ["portfolioUrl", c.portfolioUrl],
      ["githubUrl", c.githubUrl],
    ] as const) {
      if (value !== null && value !== undefined && !isLikelyUrl(value)) {
        errors.push(`contact.${field} must be an http(s) URL when provided`);
      }
    }
  }
  if (!input.workAuthorization) {
    errors.push("workAuthorization is required");
  }
  if (!input.consent || typeof input.consent !== "object") {
    errors.push("consent is required");
  } else if (!input.consent.reviewed) {
    errors.push("consent.reviewed must be true to prepare an application");
  }
  if (!Array.isArray(input.customAnswers)) {
    errors.push("customAnswers must be an array (empty when none apply)");
  }

  if (!input.resume) {
    warnings.push("No resume reference attached.");
  } else {
    validateDocRef(input.resume, "resume", errors);
  }
  if (!input.coverLetter) {
    warnings.push("No cover letter attached.");
  } else {
    validateDocRef(input.coverLetter, "coverLetter", errors);
  }
  if (!input.eeo) {
    warnings.push("No EEO answers provided.");
  }
  if (!input.source) {
    warnings.push("No source / referral field provided.");
  }
  return { errors, warnings };
}

function validateDocRef(
  ref: ApplicationDocumentRef,
  field: string,
  errors: string[],
): void {
  if (!ref.id) errors.push(`${field}.id is required`);
  if (!ref.name) errors.push(`${field}.name is required`);
  if (!ref.mimeType) errors.push(`${field}.mimeType is required`);
  if (ref.source !== "drive" && ref.source !== "local-fixture" && ref.source !== "uploaded") {
    errors.push(`${field}.source must be "drive" | "local-fixture" | "uploaded"`);
  }
  if (ref.webViewLink !== null && ref.webViewLink !== undefined && !isLikelyUrl(ref.webViewLink)) {
    errors.push(`${field}.webViewLink must be an http(s) URL`);
  }
}

function buildProviderPreview(
  provider: JobProviderId,
  jobTitle: string,
  input: ApplicationPreparationRequest,
): ApplicationPackage["providerPreview"] {
  const shape: Record<JobProviderId, string> = {
    greenhouse: "greenhouse:application",
    lever: "lever:application",
    ashby: "ashby:application",
  };
  const lines = [
    `Role: ${jobTitle}`,
    `Provider shape: ${shape[provider]}`,
    `Applicant: ${input.contact.firstName} ${input.contact.lastName} <${input.contact.email}>`,
  ];
  if (input.contact.phone) lines.push(`Phone: ${input.contact.phone}`);
  if (input.contact.location) lines.push(`Location: ${input.contact.location}`);
  if (input.preferredLocation) {
    lines.push(`Preferred location: ${input.preferredLocation}`);
  }
  lines.push(`Work authorization: ${input.workAuthorization}`);
  lines.push(
    `Resume: ${input.resume ? `${input.resume.source}:${input.resume.name}` : "—"}`,
  );
  lines.push(
    `Cover letter: ${
      input.coverLetter ? `${input.coverLetter.source}:${input.coverLetter.name}` : "—"
    }`,
  );
  if (input.source) lines.push(`Source: ${input.source}`);
  if (input.referral) {
    lines.push(`Referral: ${input.referral.name} <${input.referral.email}>`);
  }
  if (input.customAnswers.length > 0) {
    lines.push(`Custom answers: ${input.customAnswers.length}`);
    for (const ans of input.customAnswers.slice(0, 3)) {
      const trunc = ans.value.length > 60 ? `${ans.value.slice(0, 57)}…` : ans.value;
      lines.push(` · ${ans.label}: ${trunc}`);
    }
    if (input.customAnswers.length > 3) {
      lines.push(` · …and ${input.customAnswers.length - 3} more`);
    }
  }
  if (input.eeo) lines.push("EEO answers: provided (not shown).");
  return { shape: shape[provider], summaryLines: lines };
}
