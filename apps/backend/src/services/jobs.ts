import { randomUUID } from "node:crypto";
import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPackageResponse,
  ApplicationPackageState,
  ApplicationPreparationRequest,
  ApplicationProgressStep,
  ApplicationRecord,
  ApplicationRecordsResponse,
  ApplicationSubmissionResponse,
  ApplyCanonicalRequest,
  ApplyCanonicalResponse,
  AvailableJobsResponse,
  CanonicalJob,
  CandidatePackageResponse,
  CreateStandingDismissRuleRequest,
  CreateStandingDismissRuleResponse,
  DeleteStandingDismissRuleResponse,
  DismissedJobsResponse,
  JobDetail,
  JobDetailResponse,
  JobDismissRequest,
  JobDismissResponse,
  JobListing,
  JobListingsResponse,
  JobProviderId,
  JobProviderStatus,
  JobProviderStatusResponse,
  JobRestoreResponse,
  StandingDismissRulesResponse,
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
  RemotiveProvider,
  type JobProvider,
  type ProviderConfig,
} from "../providers/jobs/index.js";
import type { LlmProvider } from "../providers/openai.js";

import type { ApprovalsService } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import type { GoogleService } from "./google/index.js";
import { ApplicationAttemptRepository } from "./jobs/application-attempts.js";
import { CanonicalJobRepository } from "./jobs/canonical.js";
import { DismissedJobsRepository } from "./jobs/dismissed.js";
import {
  DismissRulesRepository,
  matchesDismissRule,
  prepareDismissRuleInput,
} from "./jobs/dismiss-rules.js";
import { JobDiscoveryService } from "./jobs/discovery.js";
import {
  decideJobEligibility,
  type JobEligibilityDecision,
} from "./jobs/eligibility.js";
import {
  rerankJobsWithLlm,
  type LlmRelevanceReport,
} from "./jobs/llm-relevance.js";
import { JobUrlValidator } from "./jobs/url-validator.js";
import { SqliteUrlVerdictStore } from "./jobs/url-verdict-store.js";
import { runApplication, type ValidationProbe } from "./jobs/application-runner.js";
import { buildGmailValidator } from "./jobs/gmail-validator.js";
import {
  DEFAULT_BROWSER_APPLY_CONFIG,
  type BrowserApplyInput,
  type BrowserApplyPort,
} from "./jobs/browser-apply-port.js";
import { PuppeteerBrowserApplyDriver } from "./jobs/puppeteer-driver.js";
import { scoreCanonicalJob } from "./jobs/ranking.js";
import { clamp, parseJobId } from "./jobs/_jobid.js";
import {
  buildProviderPreview,
  validatePrepareInput,
} from "./jobs/_validation.js";
import {
  buildNeedsReviewProgress,
  buildSeededProgress,
  failProgress,
} from "./jobs/_progress.js";
import { assertAllow, authorize } from "./permissions.js";

export { parseJobId } from "./jobs/_jobid.js";

const MAX_LIVE_POSTING_AGE_DAYS = 30;

const TARGET_AVAILABLE_JOBS = 10;
const AVAILABLE_DISCOVERY_OVERFETCH_FACTOR = 20;
const MAX_AVAILABLE_DISCOVERY_PER_PROVIDER = 500;

/**
 * Jobs service — fixture-first listing providers + per-canonical
 * application records persisted in SQLite + the one-click apply
 * flow (ADR-0010) with three execution paths.
 *
 * Contract (docs/integrations/job-boards.md + ADRs 0005, 0010, 0013,
 * 0014, 0016, 0017, 0018):
 *   - Providers never write. Read paths use public board APIs when
 *     `JOB_BOARDS_LIVE=true` and fixtures otherwise.
 *   - Application prepare is local-only. It produces an inspectable
 *     package + a warnings list.
 *   - The `prepareApplication` + `submitApplication` pair is the
 *     legacy approval-gated path. Live wire POST is authorized by
 *     ADR-0017 when `JOB_BOARDS_LIVE=true`; off-live mode keeps the
 *     `submission-deferred` audit-only behaviour.
 *   - The `applyCanonical` path is the one-click flow (ADR-0010 +
 *     ADR-0018): the apply click is the consent record, the row is
 *     claimed under a per-canonical-job unique constraint, and the
 *     execution surface is either the visible preview runner
 *     (`application-runner.ts`) or the Puppeteer browser driver
 *     (`puppeteer-driver.ts`) when live mode is on. Either way the
 *     row's `progressSteps[]` is the source of truth for the UI.
 *
 * Storage:
 *   - `applications` (legacy preview packages) live in an in-memory
 *     map keyed by random id.
 *   - `application_attempts` (one-click flow) live in SQLite via
 *     `ApplicationAttemptRepository` with a per-canonical-job unique
 *     constraint enforcing one attempt per posting.
 */
export class JobsService {
  private readonly providers: Map<JobProviderId, JobProvider>;
  private readonly packages = new Map<string, ApplicationPackage>();
  private readonly google: GoogleService | null;
  private readonly canonical: CanonicalJobRepository;
  private readonly attempts: ApplicationAttemptRepository;
  private readonly dismissed: DismissedJobsRepository;
  private readonly rules: DismissRulesRepository;
  private readonly discovery: JobDiscoveryService;
  private readonly urlValidator: JobUrlValidator;
  private readonly llm: LlmProvider | null;
  /** Browser-apply driver (ADR-0018). Lazy: null when feature disabled. */
  private readonly browserApply: BrowserApplyPort | null;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    private readonly approvals: ApprovalsService,
    private readonly db: DatabaseHandle,
    overrides: {
      providers?: Partial<Record<JobProviderId, JobProvider>>;
      /** Optional Google service used for Drive resume lookup. */
      google?: GoogleService;
      /** Test injection for the URL validator. */
      urlValidator?: JobUrlValidator;
      /** Test injection for the browser-apply driver. */
      browserApply?: BrowserApplyPort | null;
      /** Optional ADR-0037 LLM relevance reranker. */
      llmProvider?: LlmProvider | null;
      /**
       * Optional ADR-0019 CAPTCHA solver. When present, the
       * auto-instantiated PuppeteerBrowserApplyDriver receives it and
       * may route detected CAPTCHA challenges through the configured
       * third-party solver under Band A. Ignored when `browserApply`
       * is supplied directly (the caller is then responsible for
       * wiring their own solver into their port).
       */
      captchaSolver?: import("./captcha/solver.js").CaptchaSolverService | null;
    } = {},
  ) {
    this.google = overrides.google ?? null;
    this.llm = overrides.llmProvider ?? null;
    const mode = config.jobs.liveFetch ? "live" : "fixture";
    const timeoutMs = config.jobs.timeoutMs;
    const ghCfg: ProviderConfig = {
      mode,
      liveBoardSlug: config.jobs.greenhouseBoard,
      liveBoardSlugs: config.jobs.greenhouseBoards,
      timeoutMs,
    };
    const lvCfg: ProviderConfig = {
      mode,
      liveBoardSlug: config.jobs.leverCompany,
      liveBoardSlugs: config.jobs.leverCompanies,
      timeoutMs,
    };
    const ashCfg: ProviderConfig = {
      mode,
      liveBoardSlug: config.jobs.ashbyOrg,
      liveBoardSlugs: config.jobs.ashbyOrgs,
      timeoutMs,
    };
    const providers: Array<[JobProviderId, JobProvider]> = [];
    if (mode === "fixture" || config.jobs.greenhouseBoards.length > 0) {
      providers.push([
        "greenhouse",
        overrides.providers?.greenhouse ?? new GreenhouseProvider(ghCfg),
      ]);
    }
    if (mode === "fixture" || config.jobs.leverCompanies.length > 0) {
      providers.push([
        "lever",
        overrides.providers?.lever ?? new LeverProvider(lvCfg),
      ]);
    }
    if (mode === "fixture" || config.jobs.ashbyOrgs.length > 0) {
      providers.push([
        "ashby",
        overrides.providers?.ashby ?? new AshbyProvider(ashCfg),
      ]);
    }
    if (mode === "live") {
      providers.push([
        "remotive",
        overrides.providers?.remotive ??
          new RemotiveProvider({
            mode,
            liveBoardSlug: null,
            liveBoardSlugs: [],
            timeoutMs,
          }),
      ]);
    }
    this.providers = new Map<JobProviderId, JobProvider>(providers);
    this.urlValidator =
      overrides.urlValidator ??
      new JobUrlValidator({ store: new SqliteUrlVerdictStore(db) });
    this.canonical = new CanonicalJobRepository(db, this.urlValidator);
    this.attempts = new ApplicationAttemptRepository(db, this.canonical);
    this.dismissed = new DismissedJobsRepository(db, this.canonical);
    this.rules = new DismissRulesRepository(db);
    this.discovery = new JobDiscoveryService(
      this.providers as Map<string, JobProvider>,
      this.canonical,
      audit,
      this.urlValidator,
    );
    // Browser-apply driver. The Puppeteer-backed implementation
    // lazy-loads the optional dep on first use; if it is not
    // installed, the driver returns `outcome: "driver-unavailable"`
    // and the apply flow falls back to the wire-POST path.
    if (overrides.browserApply === null) {
      this.browserApply = null;
    } else if (overrides.browserApply) {
      this.browserApply = overrides.browserApply;
    } else if (config.jobs.browserApplyEnabled) {
      this.browserApply = new PuppeteerBrowserApplyDriver(
        overrides.captchaSolver ?? null,
      );
    } else {
      this.browserApply = null;
    }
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
   * does NOT require a fresh approval** — the operator's apply click
   * is the consent. With `JOB_BOARDS_LIVE=false` (default) this method
   * records the deferral and emits a `submission-deferred` audit entry;
   * with `JOB_BOARDS_LIVE=true` it may invoke the real provider POST
   * authorized by ADR-0017 (the audit entry then carries the actual
   * provider response shape).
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
    // pkg.jobId already includes the provider prefix
    // (e.g. "lever:lv-..."), so the canonical audit target is
    // `jobs:${pkg.jobId}` — matches the listing/detail format above.
    const submitTarget = `jobs:${pkg.jobId}`;

    // Fixture / dummy mode — `JOB_BOARDS_LIVE=false`. Keep the
    // pre-ADR-0017 behaviour: record a `submission-deferred` audit
    // entry, do not touch the wire. Tests rely on this path.
    if (!this.config.jobs.liveFetch) {
      const reason =
        "Submission staged: JOB_BOARDS_LIVE=false. Per ADR-0017 the " +
        "wire POST is gated on live mode; fixture/dummy mode never " +
        "issues a network call.";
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
        wire: {
          attempted: false,
          provider: null,
          endpointShape: null,
          httpStatus: null,
          reason,
        },
      };
    }

    // Live mode (ADR-0017). Build the provider input, run the wire
    // POST, audit the structured outcome, transition the package.
    const provider = this.providers.get(pkg.provider);
    if (!provider) {
      throw new NotFoundError(`Unknown provider "${pkg.provider}".`);
    }
    const { externalId } = parseJobId(pkg.jobId);
    const resumeBlob = await this.fetchResumeBytes(pkg.inputs.resume);
    const coverBlob = await this.fetchResumeBytes(pkg.inputs.coverLetter);
    const wire = await provider.submitApplication({
      externalId,
      contact: pkg.inputs.contact,
      resume: { bytes: resumeBlob, ref: pkg.inputs.resume },
      coverLetter: { bytes: coverBlob, ref: pkg.inputs.coverLetter },
      customAnswers: pkg.inputs.customAnswers,
    });
    const transitionEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.submit",
      riskClass: "low",
      reversibility: "irreversible",
      target: submitTarget,
      outcome: wire.ok ? "success" : "failure",
      detail: {
        appId: pkg.id,
        stage: wire.ok ? "submitted" : "submission_failed",
        dummyMode: false,
        wire: {
          provider: pkg.provider,
          endpointShape: wire.endpointShape,
          httpStatus: wire.httpStatus,
        },
        reason: wire.reason,
      },
    });
    const next = this.updatePackage(pkg.id, {
      state: wire.ok ? "submitted" : "submission-failed",
      updatedAt: new Date().toISOString(),
      lastTransitionAuditId: transitionEntry.id,
    });
    return {
      package: next,
      submitted: wire.ok,
      auditId: transitionEntry.id,
      reason: wire.reason,
      wire: {
        attempted: true,
        provider: pkg.provider,
        endpointShape: wire.endpointShape,
        httpStatus: wire.httpStatus,
        reason: wire.reason,
      },
    };
  }

  /**
   * Best-effort resume / cover-letter bytes fetch. Used by the live
   * wire-submit path (ADR-0017). Drive-backed refs use the existing
   * `google.driveFileContent` seam. Returns `null` when no bytes can
   * be fetched; the provider's submit method falls back to a URL
   * field when possible.
   */
  private async fetchResumeBytes(
    ref: ApplicationDocumentRef | null,
  ): Promise<Uint8Array | null> {
    if (!ref) return null;
    if (ref.source !== "drive") return null;
    if (!this.google) return null;
    try {
      const result = await this.google.driveFileContent(ref.id);
      if (result.kind === "ok") {
        return new Uint8Array(result.bytes);
      }
      return null;
    } catch {
      return null;
    }
  }

  // ---- Available-jobs feed (canonical + dedup) -----------------------

  /**
   * Unified, cross-board-deduplicated job list for the home page.
   *
   * Refreshes the canonical store from every provider (read-only), then
   * returns canonical rows the operator has neither acted on nor
   * dismissed. The exclusion sets:
   *
   *   - `attempts.liveCanonicalJobIds()` — applied + applying +
   *     needs_user_review stay hidden; failed jobs reappear so they can
   *     be retried.
   *   - `dismissed.dismissedCanonicalJobIds()` — explicit "not
   *     interested" markers (ADR-0013). Also cross-source-deduplicated
   *     by canonical hash so a resurfaced posting from a different
   *     provider stays suppressed.
   *
   *   - `rules.listAll()` — standing dismiss rules (ADR-0014). Each
   *     rule (today: company-level) is checked against every surviving
   *     canonical row; matches are filtered. This is a read-time
   *     filter — removing a rule lets matching rows reappear on the
   *     next call without any cleanup. Audit visibility of the filter
   *     comes from the rule-create / delete entries, not from
   *     synthetic per-row events on every listing.
   *
   * Successful applications hide only the exact canonical job that
   * was applied to. Display eligibility intentionally does not enforce
   * a company-level application pacing cap.
   */
  async listAvailableJobs(
    perProvider = TARGET_AVAILABLE_JOBS,
  ): Promise<AvailableJobsResponse> {
    this.allow("jobs.available.read");
    const targetCount = clamp(perProvider, TARGET_AVAILABLE_JOBS, 50);
    const discoveryPerProvider = clamp(
      targetCount * AVAILABLE_DISCOVERY_OVERFETCH_FACTOR,
      TARGET_AVAILABLE_JOBS,
      MAX_AVAILABLE_DISCOVERY_PER_PROVIDER,
    );
    const refresh = await this.discovery.refreshAll(discoveryPerProvider);
    const applied = this.attempts.liveCanonicalJobIds();
    const dismissedIds = this.dismissed.dismissedCanonicalJobIds();
    const dismissedHashes = this.dismissed.dismissedCanonicalHashes();
    const excluded = new Set<string>(applied);
    for (const id of dismissedIds) excluded.add(id);
    let available = this.canonical.listAvailable(excluded);
    // The canonical store is durable, so it can contain rows from a
    // previously configured source. The active feed must reflect the
    // currently configured provider set; otherwise old company-slug
    // rows can leak back after switching to broad discovery.
    available = available.filter((j) =>
      j.sources.some((s) => this.providers.has(s.provider)),
    );
    // Hash-level filter catches the case where the canonical row is
    // re-discovered under a new id but the same identity hash. The
    // dismissed row's `canonical_hash` mirrors the canonical row's
    // hash, so this is a stable join.
    if (dismissedHashes.size > 0) {
      available = available.filter((j) => !dismissedHashes.has(j.canonicalHash));
    }
    // Standing-rule filter (ADR-0014). Cheap O(rules × jobs); both
    // sides are small in practice. We compute the suppression count
    // for the response so the home page can render "N hidden by rule"
    // honestly in the history view.
    const activeRules = this.rules.listAll();
    let standingRuleSuppressedCount = 0;
    if (activeRules.length > 0) {
      available = available.filter((j) => {
        const m = matchesDismissRule(activeRules, j);
        if (m) standingRuleSuppressedCount += 1;
        return m === null;
      });
    }
    const beforeFreshnessFilter = available.length;
    const freshnessRejectedJobs = available
      .filter((j) => isUnavailableByFreshness(j))
      .map(rejectionLogJob);
    available = available.filter((j) => !isUnavailableByFreshness(j));
    const staleSuppressedCount = beforeFreshnessFilter - available.length;
    if (staleSuppressedCount > 0) {
      this.audit.append({
        actor: "backend.services.jobs",
        actionClass: "jobs.available.read",
        riskClass: "low",
        reversibility: "reversible",
        target: "jobs:canonical",
        outcome: "partial",
        detail: {
          staleSuppressedCount,
          maxAgeDays: MAX_LIVE_POSTING_AGE_DAYS,
          rejectedJobs: freshnessRejectedJobs.slice(0, 50),
          note: "Filtered postings without a reliable current date or older than 30 days before ranking.",
        },
      });
    }
    const eligibilityRows = available.map((job) => ({
      job,
      eligibility: decideJobEligibility(job),
    }));
    const eligibleRows = eligibilityRows.filter((row) => row.eligibility.eligible);
    const eligibilityRejected = eligibilityRows.filter(
      (row) => !row.eligibility.eligible,
    );
    available = eligibleRows.map((row) => row.job);
    this.auditEligibilityDecisions(eligibilityRows);

    type ScoredRow = CanonicalJob & {
      match: ReturnType<typeof scoreCanonicalJob>;
    };
    const scored: ScoredRow[] = available.map((job) => ({
      ...job,
      match: scoreCanonicalJob(job, {
        hardRejectJunior: true,
        hardRejectNonGta: true,
      }),
    }));
    const llmResult = await this.rerankWithLlmIfAvailable(scored);
    const finalScored = llmResult.rows;
    let kept: ScoredRow[] = finalScored.filter((j) => j.match.tier !== "reject");
    const rankRejectedCount = eligibilityRejected.length + scored.length - kept.length;
    // Sort by score descending. Ties break by recency (the canonical
    // list is already returned in `updated_at DESC` order, so a stable
    // sort preserves recency within tied score buckets).
    kept.sort((a, b) => b.match.score - a.match.score);
    const companyCapSuppressedCount = 0;
    this.auditAvailableSummary({
      refreshFetched: refresh.fetched,
      refreshedByProvider: refresh.listingsByProvider,
      afterAppliedDismissedRule: beforeFreshnessFilter,
      staleSuppressedCount,
      eligibilityRows,
      scored: finalScored,
      kept,
      llmRelevance: llmResult.report,
    });
    return {
      jobs: kept,
      liveFetchUsed: refresh.liveFetchUsed,
      providers: refresh.providerStatus,
      discoveredCount: refresh.fetched,
      appliedCount: applied.size,
      dismissedCount: dismissedIds.size,
      standingRuleSuppressedCount,
      companyCapSuppressedCount,
      staleSuppressedCount,
      rankRejectedCount,
      targetMinimumJobs: TARGET_AVAILABLE_JOBS,
      timestamp: new Date().toISOString(),
    };
  }

  private auditEligibilityDecisions(
    rows: Array<{ job: CanonicalJob; eligibility: JobEligibilityDecision }>,
  ): void {
    if (rows.length === 0) return;
    const accepted = rows.filter((row) => row.eligibility.eligible);
    const rejected = rows.filter((row) => !row.eligibility.eligible);
    const rejectedByReason: Record<string, number> = {};
    for (const row of rejected) {
      rejectedByReason[row.eligibility.reasonCode] =
        (rejectedByReason[row.eligibility.reasonCode] ?? 0) + 1;
    }
    this.audit.append({
      actor: "backend.services.jobs",
      actionClass: "jobs.available.read",
      riskClass: "low",
      reversibility: "reversible",
      target: "jobs:eligibility",
      outcome: rejected.length > 0 ? "partial" : "success",
      detail: {
        evaluatedCount: rows.length,
        acceptedCount: accepted.length,
        rejectedCount: rejected.length,
        rejectedByReason,
        acceptedSamples: accepted.slice(0, 5).map((row) => ({
          id: row.job.id,
          title: row.job.title,
          company: row.job.company,
          reasonCode: row.eligibility.reasonCode,
          salaryStatus: row.eligibility.salary.status,
          alignmentScore: row.eligibility.alignment.score,
        })),
        rejectedSamples: rejected.slice(0, 8).map((row) => ({
          id: row.job.id,
          title: row.job.title,
          company: row.job.company,
          reasonCode: row.eligibility.reasonCode,
          salaryStatus: row.eligibility.salary.status,
          engineering: row.eligibility.engineering.isEngineering,
          alignmentScore: row.eligibility.alignment.score,
          concerns: row.eligibility.concerns.slice(0, 4),
        })),
      },
    });
  }

  private auditAvailableSummary(args: {
    refreshFetched: number;
    refreshedByProvider: Record<string, JobListing[]>;
    afterAppliedDismissedRule: number;
    staleSuppressedCount: number;
    eligibilityRows: Array<{ job: CanonicalJob; eligibility: JobEligibilityDecision }>;
    scored: Array<CanonicalJob & { match: ReturnType<typeof scoreCanonicalJob> }>;
    kept: Array<CanonicalJob & { match: ReturnType<typeof scoreCanonicalJob> }>;
    llmRelevance: LlmRelevanceReport;
  }): void {
    const rejectedByEligibility = args.eligibilityRows.filter(
      (row) => !row.eligibility.eligible,
    );
    const rejectedByRanking = args.scored.filter(
      (row) => row.match.tier === "reject",
    );
    const rejectedByReason: Record<string, number> = {};
    for (const row of rejectedByEligibility) {
      rejectedByReason[row.eligibility.reasonCode] =
        (rejectedByReason[row.eligibility.reasonCode] ?? 0) + 1;
    }
    for (const row of rejectedByRanking) {
      const reason = row.match.reasonForExclusion ?? "ranking_reject";
      rejectedByReason[reason] = (rejectedByReason[reason] ?? 0) + 1;
    }
    this.audit.append({
      actor: "backend.services.jobs",
      actionClass: "jobs.available.read",
      riskClass: "low",
      reversibility: "reversible",
      target: "jobs:availability.summary",
      outcome: args.kept.length >= TARGET_AVAILABLE_JOBS ? "success" : "partial",
      detail: {
        sourceFetchCount: Object.keys(args.refreshedByProvider).length,
        rawJobsRetrieved: args.refreshFetched,
        rawJobsBySource: Object.fromEntries(
          Object.entries(args.refreshedByProvider).map(([source, jobs]) => [
            source,
            jobs.length,
          ]),
        ),
        jobsAfterAppliedDismissedAndRules: args.afterAppliedDismissedRule,
        jobsRejectedByFreshness: args.staleSuppressedCount,
        jobsRejectedByEligibility: rejectedByEligibility.length,
        jobsRejectedByRanking: rejectedByRanking.length,
        jobsRejectedByReason: rejectedByReason,
        jobsKept: args.kept.length,
        finalJobsDisplayed: args.kept.length,
        targetMinimumJobs: TARGET_AVAILABLE_JOBS,
        llmRelevance: args.llmRelevance,
        rejectedJobs: [
          ...rejectedByEligibility.map((row) => ({
            ...rejectionLogJob(row.job),
            reason: row.eligibility.reasonCode,
          })),
          ...rejectedByRanking.map((row) => ({
            ...rejectionLogJob(row),
            reason: row.match.reasonForExclusion ?? row.match.summary,
          })),
        ].slice(0, 80),
        displayedJobs: args.kept.slice(0, 50).map((row) => ({
          id: row.id,
          title: row.title,
          company: row.company,
          location: row.location,
          source: row.primaryProvider,
          postedAt: row.postedAt,
          relevanceScore: row.match.score,
          relevanceTier: row.match.tier,
          compensationConfidence: row.match.compensation.confidence,
          inclusionReason: row.match.reasonForInclusion ?? row.match.summary,
        })),
      },
    });
  }

  private async rerankWithLlmIfAvailable<T extends CanonicalJob & {
    match: ReturnType<typeof scoreCanonicalJob>;
  }>(rows: T[]): Promise<{ rows: T[]; report: LlmRelevanceReport }> {
    if (!this.llm?.isConfigured()) {
      return {
        rows,
        report: {
          status: "not_configured",
          evaluatedCount: 0,
          appliedCount: 0,
          rejectedCount: 0,
          model: null,
          reason: "LLM provider is not configured.",
        },
      };
    }
    this.allow("jobs.relevance.llm.score");
    const result = await rerankJobsWithLlm({
      rows,
      llm: this.llm,
      model: this.config.llm.openaiModel,
      timeoutMs: this.config.llm.openaiTimeoutMs,
    });
    this.audit.append({
      actor: "backend.services.jobs",
      actionClass: "jobs.relevance.llm.score",
      riskClass: "low",
      reversibility: "reversible",
      target: "jobs:relevance",
      outcome: result.report.status === "success" ? "success" : "partial",
      detail: { ...result.report },
    });
    return { rows: result.rows as T[], report: result.report };
  }

  // ---- Dismissals (ADR-0013) ------------------------------------------

  /**
   * Mark a canonical job as "not interested" and hide it from the
   * active feed. Idempotent: re-dismissing refreshes the timestamp and
   * reason rather than erroring. Never reaches a provider.
   *
   * Refuses to dismiss a canonical job that already has a terminal
   * applied record: the application history is the authoritative state
   * there, and we never want a dismissal flag racing the applied flag.
   * Restoring such a record can only happen by reversing the apply,
   * which is out of scope of this slice.
   */
  dismissCanonical(
    canonicalJobId: string,
    request: JobDismissRequest = {},
  ): JobDismissResponse {
    this.allow("jobs.application.dismiss");
    const canonical = this.canonical.read(canonicalJobId);
    if (!canonical) {
      throw new NotFoundError(`Canonical job "${canonicalJobId}" not found.`);
    }
    const existingRecord = this.attempts.findByCanonical(canonicalJobId);
    if (existingRecord && existingRecord.status === "applied") {
      throw new ValidationError(
        `Canonical job "${canonicalJobId}" was already applied to and ` +
          `cannot be dismissed. Applied jobs stay in the history view.`,
      );
    }
    const dismissal = this.dismissed.dismiss(canonical, {
      reason: request.reason ?? null,
    });
    const auditEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.dismiss",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:canonical:${canonicalJobId}`,
      outcome: "success",
      detail: {
        canonicalJobId,
        canonicalHash: canonical.canonicalHash,
        hasReason: dismissal.reason !== null,
        reasonLength: dismissal.reason?.length ?? 0,
      },
    });
    return {
      dismissal,
      auditId: auditEntry.id,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Remove a "not interested" marker. The canonical job becomes
   * eligible to reappear in the active feed on the next discovery
   * pass, provided no application record still excludes it. A
   * canonical job that has rotated out upstream stays gone — restore
   * cannot resurrect a posting the provider no longer publishes.
   */
  restoreCanonical(canonicalJobId: string): JobRestoreResponse {
    this.allow("jobs.application.restore");
    const dismissal = this.dismissed.findByCanonical(canonicalJobId);
    if (!dismissal) {
      throw new NotFoundError(
        `Canonical job "${canonicalJobId}" is not currently dismissed.`,
      );
    }
    const canonicalStillPresent = this.canonical.read(canonicalJobId) !== null;
    const applied = this.attempts.liveCanonicalJobIds().has(canonicalJobId);
    this.dismissed.restore(canonicalJobId);
    const auditEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.restore",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:canonical:${canonicalJobId}`,
      outcome: "success",
      detail: {
        canonicalJobId,
        canonicalHash: dismissal.canonicalHash,
        canonicalStillPresent,
        suppressedByApplication: applied,
      },
    });
    return {
      canonicalJobId,
      // Both gates must hold: the canonical row must still exist AND no
      // application record may still exclude it. Otherwise the restore
      // succeeds but the job will not reappear in the active feed.
      reappearsInFeed: canonicalStillPresent && !applied,
      auditId: auditEntry.id,
      timestamp: new Date().toISOString(),
    };
  }

  listDismissedJobs(): DismissedJobsResponse {
    this.allow("jobs.application.dismissed.read");
    return {
      dismissals: this.dismissed.listAll(),
      timestamp: new Date().toISOString(),
    };
  }

  // ---- Standing dismiss rules (ADR-0014) ------------------------------

  /**
   * Create a standing rule (today: company-level). Idempotent — when
   * a rule with the same normalized match value already exists, the
   * existing row is returned and `created` is false. The audit entry
   * records `created` so a no-op create is distinguishable from a
   * fresh one.
   *
   * `matchedActiveJobs` is computed eagerly so the caller (and the
   * audit log) can see how many currently-visible rows the new rule
   * will hide. The number is informational; the filter is read-time.
   */
  createStandingDismissRule(
    request: CreateStandingDismissRuleRequest,
  ): CreateStandingDismissRuleResponse {
    this.allow("jobs.standing_rule.create");
    if (!request || typeof request !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    if (request.kind !== "company") {
      throw new ValidationError(
        `Unsupported standing-rule kind "${request.kind}". Supported: company.`,
      );
    }
    if (typeof request.value !== "string" || request.value.trim().length === 0) {
      throw new ValidationError("value is required");
    }
    const { rule, created } = this.rules.create(
      prepareDismissRuleInput({
        kind: request.kind,
        value: request.value,
        reason: request.reason ?? null,
      }),
    );
    // Count current canonical rows the rule will suppress. We re-use
    // `matches` rather than running a SQL join so the normalization
    // logic stays in one place.
    let matchedActiveJobs = 0;
    const active = this.canonical.listAvailable(new Set());
    for (const j of active) {
      if (matchesDismissRule([rule], j) !== null) matchedActiveJobs += 1;
    }
    const auditEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.standing_rule.create",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:standing_rule:${rule.id}`,
      outcome: "success",
      detail: {
        ruleId: rule.id,
        kind: rule.kind,
        matchValue: rule.matchValue,
        created,
        matchedActiveJobs,
        hasReason: rule.reason !== null,
      },
    });
    return {
      rule,
      created,
      auditId: auditEntry.id,
      matchedActiveJobs,
      timestamp: new Date().toISOString(),
    };
  }

  deleteStandingDismissRule(
    ruleId: string,
  ): DeleteStandingDismissRuleResponse {
    this.allow("jobs.standing_rule.delete");
    const existing = this.rules.findById(ruleId);
    if (!existing) {
      throw new NotFoundError(`Standing dismiss rule "${ruleId}" not found.`);
    }
    const removed = this.rules.delete(ruleId);
    if (!removed) {
      throw new NotFoundError(`Standing dismiss rule "${ruleId}" not found.`);
    }
    const auditEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.standing_rule.delete",
      riskClass: "low",
      reversibility: "reversible",
      target: `jobs:standing_rule:${ruleId}`,
      outcome: "success",
      detail: {
        ruleId,
        kind: existing.kind,
        matchValue: existing.matchValue,
      },
    });
    return {
      ruleId,
      auditId: auditEntry.id,
      timestamp: new Date().toISOString(),
    };
  }

  listStandingDismissRules(): StandingDismissRulesResponse {
    this.allow("jobs.standing_rule.read");
    return {
      rules: this.rules.listAll(),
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
   *   5. Run the configured execution path (preview when live mode is
   *      off; ADR-0017 wire-submit / ADR-0018 browser-submit when live
   *      mode is on). No approval gate per ADR-0010.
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

    // ADR-0014: a standing rule blocks the canonical row from the
    // active feed, but never blocks an explicit apply click. If the
    // user reached this endpoint directly (URL, command, restored
    // history row), proceed and emit a warning. We do NOT auto-remove
    // the rule — the user can do that explicitly from the history.
    const activeRules = this.rules.listAll();
    const ruleMatch = matchesDismissRule(activeRules, canonical);
    const ruleOverrideWarnings: string[] = ruleMatch
      ? [
          `Applied despite standing rule "${ruleMatch.kind}=${ruleMatch.displayValue}". ` +
            `The rule still blocks this employer in the active feed.`,
        ]
      : [];

    const existing =
      this.attempts.findByIdempotencyKey(idempotencyKey) ??
      this.attempts.findByCanonical(canonicalJobId);
    if (existing) {
      const driven = this.shortCircuitExisting(existing);
      return {
        record: driven.record,
        created: false,
        warnings: ruleOverrideWarnings,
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
      this.attempts.update(claim.record.id, {
        progressSteps: buildNeedsReviewProgress(
          missing,
          claim.record.progressSteps,
        ),
      });
      const refreshed = this.attempts.get(claim.record.id);
      const out = refreshed ?? claim.record;
      return {
        record: out,
        created: claim.created,
        warnings: ruleOverrideWarnings,
        reason: out.statusReason ?? "Missing required data.",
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
    // Seed the four-step progress trail so the row already carries
    // "preparing → resolving resume → packaging → submitting" the
    // moment it is claimed. The terminal step transitions to its
    // final state below; everything before "submitting" is already
    // done by the time the claim succeeds.
    const seededProgress = buildSeededProgress();
    const prepared = await this.prepareApplication(prepInput);
    const claim = this.attempts.claim({
      canonicalJobId,
      sourceProvider: primarySource.provider,
      sourceExternalId: primarySource.externalId,
      sourceJobId: primarySource.jobId,
      package: prepared.package,
      idempotencyKey,
      resumeRef: resume,
      progressSteps: seededProgress,
    });
    if (!claim.created) {
      // Concurrent click won the race. The winner's row is authoritative;
      // discard our newly-prepared (low-risk dummy) package and return
      // the existing record.
      const driven = this.shortCircuitExisting(claim.record);
      return {
        record: driven.record,
        created: false,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: driven.reason,
        timestamp: new Date().toISOString(),
      };
    }
    try {
      // 5a. Browser-driver path (ADR-0018). Runs first when the
      //     driver is enabled AND live mode is on AND a valid
      //     allowlisted posting URL is on the canonical row. The
      //     driver streams progress events; we persist each tick so
      //     the frontend's poll sees live progress.
      //
      //     A single retry is allowed for transient outcomes
      //     (`timeout`, `submit-failed`). Outcomes that signal a
      //     structural mismatch with the page (`form-not-detected`,
      //     `disallowed-host`, `driver-unavailable`) are NOT retried
      //     — re-driving the same URL will fail the same way.
      let browserOutcome = await this.maybeRunBrowserApply(
        claim.record.id,
        canonical,
        resume,
      );
      if (
        browserOutcome &&
        (browserOutcome.outcome === "timeout" ||
          browserOutcome.outcome === "submit-failed")
      ) {
        const retrySeparator: ApplicationProgressStep = {
          stage: "preparing",
          label: `Retrying after ${browserOutcome.outcome === "timeout" ? "timeout" : "submit failure"}`,
          status: "active",
          at: new Date().toISOString(),
          note: "One retry allowed for transient browser failures.",
          detail: { kind: "action", actionId: "browser-retry" },
        };
        const priorSteps = browserOutcome.steps;
        const retry = await this.maybeRunBrowserApply(
          claim.record.id,
          canonical,
          resume,
        );
        if (retry) {
          browserOutcome = {
            ...retry,
            steps: [...priorSteps, retrySeparator, ...retry.steps],
          };
        }
      }
      if (browserOutcome && browserOutcome.outcome === "captcha_blocked") {
        this.attempts.update(claim.record.id, {
          status: "needs_user_action",
          needsUserReviewReason: browserOutcome.reason,
          progressSteps: browserOutcome.steps,
          completed: true,
        });
        const refreshed = this.attempts.get(claim.record.id)!;
        return {
          record: refreshed,
          created: true,
          warnings: [...ruleOverrideWarnings, ...prepared.warnings],
          reason: browserOutcome.reason,
          timestamp: new Date().toISOString(),
        };
      }
      if (browserOutcome && browserOutcome.outcome === "auth_blocked") {
        this.attempts.update(claim.record.id, {
          status: "needs_user_action",
          needsUserReviewReason: browserOutcome.reason,
          progressSteps: browserOutcome.steps,
          completed: true,
        });
        const refreshed = this.attempts.get(claim.record.id)!;
        return {
          record: refreshed,
          created: true,
          warnings: [...ruleOverrideWarnings, ...prepared.warnings],
          reason: browserOutcome.reason,
          timestamp: new Date().toISOString(),
        };
      }
      if (
        browserOutcome &&
        browserOutcome.outcome === "manual-review-required"
      ) {
        this.attempts.update(claim.record.id, {
          status: "needs_user_review",
          needsUserReviewReason: browserOutcome.reason,
          progressSteps: browserOutcome.steps,
          completed: true,
        });
        const refreshed = this.attempts.get(claim.record.id)!;
        return {
          record: refreshed,
          created: true,
          warnings: [...ruleOverrideWarnings, ...prepared.warnings],
          reason: browserOutcome.reason,
          timestamp: new Date().toISOString(),
        };
      }
      if (browserOutcome && browserOutcome.outcome === "submitted") {
        // Browser confirmed a submit (with or without a confirmation
        // page). Run Gmail validation as a secondary signal so the
        // verdict carries the strongest evidence available.
        const detail = await this.lookupDetailForRunner(primarySource.jobId);
        const gmailProbe = await this.validationProbe()({
          canonical,
          detail,
          applicant: this.config.applicant,
          resume,
        });
        const channels = [
          ...gmailProbe.channelsChecked,
          "confirmation-page" as const,
        ];
        const validation = {
          outcome:
            gmailProbe.outcome === "verified"
              ? ("verified" as const)
              : browserOutcome.confirmationEvidence
                ? ("verified" as const)
                : ("unverified" as const),
          reason:
            gmailProbe.outcome === "verified"
              ? gmailProbe.reason
              : browserOutcome.confirmationEvidence
                ? browserOutcome.confirmationEvidence.headline
                : "Submitted via browser; no confirmation evidence yet.",
          channelsChecked: channels,
          evidence:
            gmailProbe.evidence ?? browserOutcome.confirmationEvidence,
          at: new Date().toISOString(),
        };
        this.attempts.update(claim.record.id, {
          status: "applied",
          progressSteps: browserOutcome.steps,
          validation,
          completed: true,
        });
        const refreshed = this.attempts.get(claim.record.id)!;
        return {
          record: refreshed,
          created: true,
          warnings: [...ruleOverrideWarnings, ...prepared.warnings],
          reason: validation.reason,
          timestamp: new Date().toISOString(),
        };
      }

      // 5b. Browser was attempted but did not submit, did not block on
      //     CAPTCHA/auth, and was already retried where retry was
      //     meaningful. The synthetic preview runner CANNOT honestly
      //     report on a failed real attempt — it would fabricate
      //     "First name: …, Email: …, Click submit (skipped)" steps for
      //     a form that was never found and a submit that never
      //     happened. Instead, attempt a real wire-POST as the last
      //     fallback (ADR-0017) when live mode is on, then mark
      //     `failed` if that also did not submit. No fall-through to
      //     `runApplication`.
      if (browserOutcome) {
        if (this.config.jobs.liveFetch) {
          let submission: ApplicationSubmissionResponse | null = null;
          let submissionError: string | null = null;
          try {
            submission = await this.submitApplication(
              prepared.package.id,
              undefined,
            );
          } catch (err) {
            submissionError =
              err instanceof Error ? err.message : "Wire-POST threw.";
          }
          if (submission && submission.submitted) {
            const detail = await this.lookupDetailForRunner(
              primarySource.jobId,
            );
            const gmailProbe = await this.validationProbe()({
              canonical,
              detail,
              applicant: this.config.applicant,
              resume,
            });
            const validation = {
              outcome:
                gmailProbe.outcome === "verified"
                  ? ("verified" as const)
                  : ("unverified" as const),
              reason:
                gmailProbe.outcome === "verified"
                  ? gmailProbe.reason
                  : "Submitted via wire-POST after browser failed; Gmail confirmation not yet observed.",
              channelsChecked: [
                "wire-level-submit" as const,
                ...gmailProbe.channelsChecked.filter(
                  (c) => c !== "wire-level-submit",
                ),
              ],
              evidence: gmailProbe.evidence,
              at: new Date().toISOString(),
            };
            const wireStep: ApplicationProgressStep = {
              stage: "submitted",
              label: "Wire-POST submitted (fallback)",
              status: "passed",
              at: new Date().toISOString(),
              note:
                submission.reason ??
                "Wire-POST succeeded after the browser path failed.",
              detail: { kind: "action", actionId: "wire-post-submitted" },
            };
            this.attempts.update(claim.record.id, {
              status: "applied",
              packageState: submission.package.state,
              lastTransitionAuditId: submission.auditId,
              preparedAuditId: prepared.package.preparedAuditId,
              progressSteps: [...browserOutcome.steps, wireStep],
              validation,
              completed: true,
            });
            const refreshed = this.attempts.get(claim.record.id)!;
            return {
              record: refreshed,
              created: true,
              warnings: [...ruleOverrideWarnings, ...prepared.warnings],
              reason: validation.reason,
              timestamp: new Date().toISOString(),
            };
          }
          // Wire-POST did not submit (or threw). Continue to the
          // failure path below with a combined reason so the operator
          // sees both attempts.
          const wireReason =
            submissionError ??
            (submission ? submission.reason : null) ??
            "Wire-POST fallback did not submit.";
          const wireStep: ApplicationProgressStep = {
            stage: "failed",
            label: "Wire-POST fallback failed",
            status: "failed",
            at: new Date().toISOString(),
            note: wireReason,
            detail: { kind: "action", actionId: "wire-post-failed" },
          };
          const failReason = `${browserOutcome.reason} ${wireReason}`.trim();
          this.attempts.update(claim.record.id, {
            status: "failed",
            failureReason: failReason,
            progressSteps: [...browserOutcome.steps, wireStep],
            completed: true,
          });
          const refreshed = this.attempts.get(claim.record.id)!;
          return {
            record: refreshed,
            created: true,
            warnings: [...ruleOverrideWarnings, ...prepared.warnings],
            reason: failReason,
            timestamp: new Date().toISOString(),
          };
        }
        // Live mode is off — the wire-POST path is a no-op
        // (`submission-deferred`) and the browser already failed.
        // Mark the row as failed with the browser's reason; never
        // pretend the apply went through.
        const failReason =
          browserOutcome.reason ||
          "Apply failed before any submission could be made.";
        this.attempts.update(claim.record.id, {
          status: "failed",
          failureReason: failReason,
          progressSteps: browserOutcome.steps,
          completed: true,
        });
        const refreshed = this.attempts.get(claim.record.id)!;
        return {
          record: refreshed,
          created: true,
          warnings: [...ruleOverrideWarnings, ...prepared.warnings],
          reason: failReason,
          timestamp: new Date().toISOString(),
        };
      }

      // 5c. Browser was not attempted at all (no live mode + no port,
      //     or no allowlisted URL on the canonical row). The synthetic
      //     preview runner is only meaningful here — it documents
      //     "what would have been sent" for fixture/dev mode. In live
      //     mode without a browser port we still issue the real
      //     wire-POST first, and we only claim `applied` if that
      //     wire-POST actually submitted.
      const submission = await this.submitApplication(
        prepared.package.id,
        undefined,
      );
      const detail = await this.lookupDetailForRunner(primarySource.jobId);
      const runnerLiveSteps: ApplicationProgressStep[] = [];
      const persistRunnerStep = async (step: ApplicationProgressStep) => {
        runnerLiveSteps.push(step);
        try {
          this.attempts.update(claim.record.id, {
            status: "applying",
            progressSteps: [...runnerLiveSteps],
          });
        } catch {
          // The final record update below writes the complete runner
          // trail; a transient live-progress write failure must not
          // abort the apply.
        }
      };
      const runner = await runApplication(
        {
          canonical,
          detail,
          applicant: this.config.applicant,
          resume,
        },
        this.validationProbe(),
        persistRunnerStep,
      );
      // In live mode, a wire-POST that did not submit is a real
      // failure — never claim `applied`. In fixture/preview mode
      // (`liveFetch=false`) the synthetic runner is honest about being
      // a preview ("Click submit: skipped — preview execution path")
      // and we keep the legacy `applied` mark so dev UX is preserved;
      // the validation outcome still drives the verdict.
      const wirePostFailedLive =
        this.config.jobs.liveFetch && !submission.submitted;
      const status =
        runner.validation.outcome === "failed" || wirePostFailedLive
          ? "failed"
          : "applied";
      this.attempts.update(claim.record.id, {
        status,
        packageState: submission.package.state,
        lastTransitionAuditId: submission.auditId,
        preparedAuditId: prepared.package.preparedAuditId,
        progressSteps: runner.steps,
        validation: runner.validation,
        failureReason:
          status === "failed"
            ? (submission.reason ?? runner.validation.reason)
            : undefined,
        completed: true,
      });
      const refreshed = this.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: wirePostFailedLive
          ? (submission.reason ?? runner.validation.reason)
          : runner.validation.reason,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "Apply failed.";
      this.attempts.update(claim.record.id, {
        status: "failed",
        failureReason: reason,
        progressSteps: failProgress(seededProgress, reason),
        completed: true,
      });
      const refreshed = this.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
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
        ? "Already applied."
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

  /**
   * Run the ADR-0018 browser-driver path if and only if:
   *   - `JOB_BOARDS_LIVE=true` (the global wire/browser gate),
   *   - a `browserApply` port is configured,
   *   - the canonical job carries a posting URL whose host is on the
   *     per-provider allowlist (the port enforces this too; we
   *     short-circuit early so we don't pay the Puppeteer warmup
   *     cost when we already know the URL is unusable).
   *
   * Returns the driver's outcome (which always carries the durable
   * step trail) or `null` when the driver was skipped. Progress
   * events stream into the DB on every tick so the frontend's 1.5s
   * poll surfaces a live execution log.
   */
  private async maybeRunBrowserApply(
    attemptId: string,
    canonical: CanonicalJob,
    resume: ApplicationDocumentRef | null,
  ) {
    if (!this.config.jobs.liveFetch) return null;
    if (!this.browserApply) return null;
    const source = canonical.sources[0];
    if (!source) return null;
    const postingUrl = source.applyUrl ?? source.url ?? canonical.primaryUrl;
    if (!postingUrl) return null;
    const applicant = this.config.applicant;
    const resumeBytes = await this.fetchResumeBytes(resume);
    const input: BrowserApplyInput = {
      provider: source.provider,
      postingUrl,
      parentActionId: attemptId,
      applicant: {
        firstName: applicant.firstName ?? "",
        lastName: applicant.lastName ?? "",
        email: applicant.email ?? "",
        phone: applicant.phone,
        location: applicant.location,
        linkedinUrl: applicant.linkedinUrl,
        portfolioUrl: applicant.portfolioUrl,
        githubUrl: applicant.githubUrl,
        salaryExpectation: applicant.salaryExpectation,
      },
      resume: resume
        ? {
            bytes: resumeBytes,
            filename: resume.name || "resume.pdf",
            mimeType: resume.mimeType || "application/pdf",
            webViewLink: resume.webViewLink ?? null,
          }
        : null,
    };
    // Persist on every step. The closure captures the durable attempt
    // id so the frontend's poll picks up each event as it lands.
    const liveSteps: ApplicationProgressStep[] = [];
    const persist = (step: ApplicationProgressStep) => {
      liveSteps.push(step);
      try {
        this.attempts.update(attemptId, {
          status: "applying",
          progressSteps: liveSteps,
        });
      } catch {
        // Persistence failures here are non-fatal — the driver still
        // returns the steps in its final result so the caller can
        // record them as a single batch.
      }
      // Mirror every meaningful step into the audit log. Steps
      // record only the safe display label + selector + URL host;
      // raw values never reach this path because the driver masked
      // them before emitting.
      this.audit.append({
        actor: "backend.services.jobs.applications.browser",
        actionClass: "jobs.application.apply",
        riskClass: "low",
        reversibility: "irreversible",
        target: `jobs:canonical:${canonical.id}`,
        outcome: step.status === "failed" ? "failure" : "partial",
        detail: {
          stage: step.stage,
          status: step.status,
          label: step.label,
          eventId:
            step.detail && step.detail.kind === "browser"
              ? step.detail.eventId
              : undefined,
          urlHost:
            step.detail && step.detail.kind === "browser"
              ? step.detail.urlHost
              : undefined,
          selector:
            step.detail && step.detail.kind === "browser"
              ? step.detail.selector
              : undefined,
        },
      });
    };
    try {
      return await this.browserApply.apply(
        input,
        persist,
        DEFAULT_BROWSER_APPLY_CONFIG,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Driver threw.";
      const errorStep: ApplicationProgressStep = {
        stage: "failed",
        label: "Browser driver crashed",
        status: "failed",
        at: new Date().toISOString(),
        note: reason,
        detail: { kind: "browser", eventId: "driver-crash", urlHost: "unknown" },
      };
      persist(errorStep);
      return {
        outcome: "submit-failed" as const,
        finalStatus: null,
        reason,
        confirmationEvidence: null,
        steps: liveSteps,
      };
    }
  }

  /**
   * Resolve a `JobDetail` for the runner's plan. Returns `null` when
   * the provider's detail surface is unreachable — the runner falls
   * back to the canonical-job shape (no custom questions, generic
   * fields). This is best-effort: a missing detail does not block
   * the apply flow.
   */
  private async lookupDetailForRunner(jobId: string): Promise<JobDetail | null> {
    try {
      const res = await this.jobDetail(jobId);
      return res.job;
    } catch {
      return null;
    }
  }

  /**
   * Build the validation probe the runner uses for its post-submit
   * channel. Currently composes a single secondary check — Gmail
   * confirmation — and reports `deferred` when Gmail isn't connected.
   * Future per-provider+account ADRs would add a wire-level probe
   * here before the Gmail fallback.
   */
  private validationProbe(): ValidationProbe {
    return buildGmailValidator(this.google);
  }

  private allow(actionClass: string): void {
    // 'require-approval' is tolerated here — the submission flow
    // handles approvals explicitly. Listing/status/detail/prepare are
    // low-risk and return 'allow'.
    assertAllow(actionClass, {
      onNonAllow: "forbidden-on-deny",
      messageStyle: "plain",
    });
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

function isUnavailableByFreshness(job: CanonicalJob): boolean {
  if (!job.postedAt) return true;
  const posted = Date.parse(job.postedAt);
  if (!Number.isFinite(posted)) return true;
  const ageMs = Date.now() - posted;
  if (ageMs <= 0) return false;
  return ageMs > MAX_LIVE_POSTING_AGE_DAYS * 24 * 60 * 60 * 1000;
}

function rejectionLogJob(job: CanonicalJob): {
  id: string;
  title: string;
  company: string;
  location: string;
  source: JobProviderId;
  postedAt: string | null;
} {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    source: job.primaryProvider,
    postedAt: job.postedAt,
  };
}
