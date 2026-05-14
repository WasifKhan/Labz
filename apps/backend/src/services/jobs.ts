import { randomUUID } from "node:crypto";
import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPackageResponse,
  ApplicationPackageState,
  ApplicationPreparationRequest,
  ApplicationSubmissionResponse,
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
import {
  ApprovalRequiredError,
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

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    private readonly approvals: ApprovalsService,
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
   * Submission stub. Always either issues an approval (returning 409
   * via ApprovalRequiredError) or, if a granted approval is supplied,
   * records a 'submission-deferred' state. NEVER calls a third party.
   */
  async submitApplication(
    appId: string,
    approvalId: string | undefined,
  ): Promise<ApplicationSubmissionResponse> {
    this.allow("jobs.application.submit");
    const pkg = this.packages.get(appId);
    if (!pkg) throw new NotFoundError(`Application "${appId}" not found.`);
    if (!pkg.inputs.consent.authorizesSubmission) {
      throw new ForbiddenError(
        "Application package is missing consent.authorizesSubmission=true.",
      );
    }
    // Per root CLAUDE.md §12 we hard-block real submission even when
    // the operator approves. This is the safety floor, not a config.
    const reason =
      "Submission stubbed in this slice: root CLAUDE.md §12 blocks " +
      "external job-application submissions until an ADR explicitly " +
      "authorizes a provider+account pairing.";

    // pkg.jobId already includes the provider prefix
    // (e.g. "lever:lv-..."), so the canonical audit target is
    // `jobs:${pkg.jobId}` — matches the listing/detail format above.
    const submitTarget = `jobs:${pkg.jobId}`;

    if (!approvalId) {
      const approval = this.approvals.create({
        actionClass: "jobs.application.submit",
        riskClass: "high",
        reversibility: "irreversible",
        intent: `Submit application "${pkg.jobSnapshot.title}" at ${pkg.jobSnapshot.company} via ${pkg.provider}.`,
        target: submitTarget,
        payloadPreview: pkg.providerPreview.summaryLines.join("\n"),
      });
      const transitionEntry = this.audit.append({
        actor: "backend.services.jobs.applications",
        actionClass: "jobs.application.submit",
        riskClass: "high",
        reversibility: "irreversible",
        target: submitTarget,
        outcome: "denied",
        approvalId: approval.id,
        detail: {
          appId: pkg.id,
          stage: "approval_required",
          dummyMode: pkg.dummyMode,
        },
      });
      this.updatePackage(pkg.id, {
        state: "approval-pending",
        approvalId: approval.id,
        updatedAt: new Date().toISOString(),
        lastTransitionAuditId: transitionEntry.id,
      });
      throw new ApprovalRequiredError(
        approval.id,
        "Submission requires a fresh approval. Review the application " +
          "preview at the approval surface, then re-call submit with the " +
          "approval id.",
      );
    }

    const approval = this.approvals.get(approvalId);
    if (!approval) throw new NotFoundError(`Approval "${approvalId}" not found.`);
    if (approval.actionClass !== "jobs.application.submit") {
      throw new ForbiddenError(
        `Approval "${approvalId}" does not gate jobs.application.submit.`,
      );
    }
    if (approval.state === "pending") {
      throw new ApprovalRequiredError(
        approval.id,
        "Approval is still pending. Decide it before retrying submission.",
      );
    }
    if (approval.state === "denied" || approval.state === "expired") {
      const transitionEntry = this.audit.append({
        actor: "backend.services.jobs.applications",
        actionClass: "jobs.application.submit",
        riskClass: "high",
        reversibility: "irreversible",
        target: submitTarget,
        outcome: approval.state === "denied" ? "denied" : "timed-out",
        approvalId: approval.id,
        detail: { appId: pkg.id, approvalState: approval.state },
      });
      const next = this.updatePackage(pkg.id, {
        state: approval.state === "denied" ? "approval-denied" : "approval-expired",
        approvalId: approval.id,
        updatedAt: new Date().toISOString(),
        lastTransitionAuditId: transitionEntry.id,
      });
      return {
        package: next,
        submitted: false,
        auditId: transitionEntry.id,
        reason:
          approval.state === "denied"
            ? "Operator denied submission at the approval surface."
            : "Approval expired without a decision.",
      };
    }
    // Granted. We STILL do not submit — record the stub.
    const transitionEntry = this.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.submit",
      riskClass: "high",
      reversibility: "irreversible",
      target: submitTarget,
      outcome: "partial",
      approvalId: approval.id,
      detail: {
        appId: pkg.id,
        stage: "submission_deferred",
        dummyMode: pkg.dummyMode,
        reason,
      },
    });
    const next = this.updatePackage(pkg.id, {
      state: "submission-deferred",
      approvalId: approval.id,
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
