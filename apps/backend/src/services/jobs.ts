import type {
  ApplicationPackage,
  ApplicationPackageResponse,
  ApplicationPreparationRequest,
  ApplicationRecordsResponse,
  ApplicationSubmissionResponse,
  ApplyCanonicalRequest,
  ApplyCanonicalResponse,
  AvailableJobsResponse,
  CandidatePackageResponse,
  CreateStandingDismissRuleRequest,
  CreateStandingDismissRuleResponse,
  DeleteStandingDismissRuleResponse,
  DismissedJobsResponse,
  JobDetailResponse,
  JobDismissRequest,
  JobDismissResponse,
  JobListingsResponse,
  JobProviderId,
  JobProviderStatusResponse,
  JobRestoreResponse,
  StandingDismissRulesResponse,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import type { DatabaseHandle } from "../db/index.js";
import {
  AshbyProvider,
  GreenhouseProvider,
  LeverProvider,
  RemotiveProvider,
  RemoteOkProvider,
  HimalayasProvider,
  JobicyProvider,
  ArbeitnowProvider,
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
import { DismissRulesRepository } from "./jobs/dismiss-rules.js";
import { JobDiscoveryService } from "./jobs/discovery.js";
import { JobUrlValidator } from "./jobs/url-validator.js";
import { SqliteUrlVerdictStore } from "./jobs/url-verdict-store.js";
import { type ValidationProbe } from "./jobs/application-runner.js";
import { type BrowserApplyPort } from "./jobs/browser-apply-port.js";
import { PuppeteerBrowserApplyDriver } from "./jobs/puppeteer-driver.js";
import * as listings from "./jobs/service-listings.js";
import * as preparation from "./jobs/service-preparation.js";
import * as records from "./jobs/service-records.js";
import * as dismissM from "./jobs/service-dismiss.js";
import * as statusM from "./jobs/service-status.js";
import * as submission from "./jobs/service-submission.js";

export { parseJobId } from "./jobs/_jobid.js";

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
  readonly providers: Map<JobProviderId, JobProvider>;
  readonly packages = new Map<string, ApplicationPackage>();
  readonly google: GoogleService | null;
  readonly canonical: CanonicalJobRepository;
  readonly attempts: ApplicationAttemptRepository;
  readonly dismissed: DismissedJobsRepository;
  readonly rules: DismissRulesRepository;
  readonly discovery: JobDiscoveryService;
  readonly urlValidator: JobUrlValidator;
  readonly llm: LlmProvider | null;
  /** Browser-apply driver (ADR-0018). Lazy: null when feature disabled. */
  readonly browserApply: BrowserApplyPort | null;

  constructor(
    readonly config: AppConfig,
    readonly audit: AuditLog,
    readonly approvals: ApprovalsService,
    readonly db: DatabaseHandle,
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
      // ADR-0038: RemoteOK is a second broad-discovery source. Same
      // read-only posture as Remotive; the canonical layer dedups
      // overlap by URL + (company, title, location) similarity.
      providers.push([
        "remoteok",
        overrides.providers?.remoteok ??
          new RemoteOkProvider({
            mode,
            liveBoardSlug: null,
            liveBoardSlugs: [],
            timeoutMs,
          }),
      ]);
      // Himalayas, Jobicy, Arbeitnow — same read-only broad-discovery
      // posture as Remotive / RemoteOK. Each is public, no-auth,
      // and runs through the same canonical / dedup / ranking
      // pipeline. Per-source failures are source-local.
      providers.push([
        "himalayas",
        overrides.providers?.himalayas ??
          new HimalayasProvider({
            mode,
            liveBoardSlug: null,
            liveBoardSlugs: [],
            timeoutMs,
          }),
      ]);
      providers.push([
        "jobicy",
        overrides.providers?.jobicy ??
          new JobicyProvider({
            mode,
            liveBoardSlug: null,
            liveBoardSlugs: [],
            timeoutMs,
          }),
      ]);
      providers.push([
        "arbeitnow",
        overrides.providers?.arbeitnow ??
          new ArbeitnowProvider({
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
    return statusM.providerCount(this);
  }

  liveModeEnabled(): boolean {
    return statusM.liveModeEnabled(this);
  }

  // ---- Status ---------------------------------------------------------

  async status(): Promise<JobProviderStatusResponse> {
    return statusM.status(this);
  }

  // ---- Listings -------------------------------------------------------

  /**
   * Sample listings for the home page: one card per provider.
   */
  async sampleListings(perProvider = 1): Promise<JobListingsResponse> {
    return listings.sampleListings(this, perProvider);
  }

  // ---- Detail ---------------------------------------------------------

  async jobDetail(jobId: string): Promise<JobDetailResponse> {
    return listings.jobDetail(this, jobId);
  }

  // ---- Candidate package (review screen) -----------------------------

  async buildCandidatePackage(jobId: string): Promise<CandidatePackageResponse> {
    return preparation.buildCandidatePackage(this, jobId);
  }

  // ---- Application package -------------------------------------------

  async prepareApplication(
    input: ApplicationPreparationRequest,
  ): Promise<ApplicationPackageResponse> {
    return preparation.prepareApplication(this, input);
  }

  listPackages(): ApplicationPackage[] {
    return records.listPackages(this);
  }

  getPackage(id: string): ApplicationPackage | null {
    return records.getPackage(this, id);
  }

  async submitApplication(
    appId: string,
    approvalId?: string | undefined,
  ): Promise<ApplicationSubmissionResponse> {
    return submission.submitApplication(this, appId, approvalId);
  }

  // ---- Available-jobs feed (canonical + dedup) -----------------------

  async listAvailableJobs(perProvider?: number): Promise<AvailableJobsResponse> {
    return listings.listAvailableJobs(this, perProvider);
  }

  // ---- Dismissals (ADR-0013) ------------------------------------------

  dismissCanonical(
    canonicalJobId: string,
    request: JobDismissRequest = {},
  ): JobDismissResponse {
    return dismissM.dismissCanonical(this, canonicalJobId, request);
  }

  restoreCanonical(canonicalJobId: string): JobRestoreResponse {
    return dismissM.restoreCanonical(this, canonicalJobId);
  }

  listDismissedJobs(): DismissedJobsResponse {
    return dismissM.listDismissedJobs(this);
  }

  // ---- Standing dismiss rules (ADR-0014) ------------------------------

  createStandingDismissRule(
    request: CreateStandingDismissRuleRequest,
  ): CreateStandingDismissRuleResponse {
    return dismissM.createStandingDismissRule(this, request);
  }

  deleteStandingDismissRule(
    ruleId: string,
  ): DeleteStandingDismissRuleResponse {
    return dismissM.deleteStandingDismissRule(this, ruleId);
  }

  listStandingDismissRules(): StandingDismissRulesResponse {
    return dismissM.listStandingDismissRules(this);
  }

  async applyCanonical(
    canonicalJobId: string,
    request: ApplyCanonicalRequest,
  ): Promise<ApplyCanonicalResponse> {
    return submission.applyCanonical(this, canonicalJobId, request);
  }

  listApplicationRecords(): ApplicationRecordsResponse {
    return records.listApplicationRecords(this);
  }

  // ---- Internals ------------------------------------------------------

  updatePackage(
    id: string,
    patch: Partial<
      Pick<
        ApplicationPackage,
        "state" | "approvalId" | "updatedAt" | "lastTransitionAuditId"
      >
    >,
  ): ApplicationPackage {
    return records.updatePackage(this, id, patch);
  }

  /** Validation probe used by tests + by service-submission. */
  validationProbe(): ValidationProbe {
    return statusM.validationProbe(this);
  }
}
