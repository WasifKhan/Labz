import { randomUUID } from "node:crypto";

import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPackageResponse,
  ApplicationPreparationRequest,
  CandidatePackageResponse,
  JobDetail,
} from "@waz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";

import { parseJobId } from "./_jobid.js";
import { buildProviderPreview, validatePrepareInput } from "./_validation.js";
import { allowJobsAction, type JobsContext } from "./_service-deps.js";

export async function buildCandidatePackage(
  ctx: JobsContext,
  jobId: string,
): Promise<CandidatePackageResponse> {
  allowJobsAction("jobs.candidate.assemble");
  const { provider, externalId } = parseJobId(jobId);
  const p = ctx.providers.get(provider);
  if (!p) throw new NotFoundError(`Unknown provider "${provider}".`);
  const detail = await p.getJob(externalId);
  if (!detail) throw new NotFoundError(`Job "${jobId}" not found.`);
  const job: JobDetail = detail.detail;

  const driveLookup = ctx.google
    ? await ctx.google.findResumeCandidates(ctx.config.applicant.resumeNameHint)
    : { items: [], note: "Drive lookup not available.", attempted: false };

  const resumeCandidates: ApplicationDocumentRef[] = driveLookup.items.map((f) => ({
    id: f.id,
    source: "drive",
    name: f.name,
    mimeType: f.mimeType,
    webViewLink: f.webViewLink,
  }));
  const fallbackResume: ApplicationDocumentRef | null = resumeCandidates[0] ?? null;

  const profile = ctx.config.applicant;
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

  ctx.audit.append({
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
    testMode: !ctx.config.jobs.submissionsAuthorized,
    submissionMode: "handoff-only",
    timestamp: new Date().toISOString(),
  };
}

export async function prepareApplication(
  ctx: JobsContext,
  input: ApplicationPreparationRequest,
): Promise<ApplicationPackageResponse> {
  allowJobsAction("jobs.application.prepare");
  const validation = validatePrepareInput(input);
  if (validation.errors.length > 0) {
    throw new ValidationError(validation.errors[0]!, { issues: validation.errors });
  }
  const { provider, externalId } = parseJobId(input.jobId);
  const p = ctx.providers.get(provider);
  if (!p) throw new NotFoundError(`Unknown provider "${provider}".`);

  const detail = await p.getJob(externalId);
  if (!detail) throw new NotFoundError(`Job "${input.jobId}" not found.`);

  const preview = buildProviderPreview(provider, detail.detail.title, input);
  const id = `app-${randomUUID()}`;
  const now = new Date().toISOString();
  const auditEntry = ctx.audit.append({
    actor: "backend.services.jobs.applications",
    actionClass: "jobs.application.prepare",
    riskClass: "low",
    reversibility: "reversible",
    target: `jobs:${provider}:${externalId}`,
    outcome: "success",
    detail: {
      appId: id,
      dummyMode: !ctx.config.jobs.submissionsAuthorized,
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
    dummyMode: !ctx.config.jobs.submissionsAuthorized,
    inputs: input,
    providerPreview: preview,
  };
  ctx.packages.set(id, pkg);
  return {
    package: pkg,
    warnings: validation.warnings,
    timestamp: now,
  };
}

/**
 * Best-effort resume / cover-letter bytes fetch. Used by the live
 * wire-submit path (ADR-0017). Drive-backed refs use the existing
 * `google.driveFileContent` seam. Returns `null` when no bytes can
 * be fetched; the provider's submit method falls back to a URL
 * field when possible.
 */
export async function fetchResumeBytes(
  ctx: JobsContext,
  ref: ApplicationDocumentRef | null,
): Promise<Uint8Array | null> {
  if (!ref) return null;
  if (ref.source !== "drive") return null;
  if (!ctx.google) return null;
  try {
    const result = await ctx.google.driveFileContent(ref.id);
    if (result.kind === "ok") {
      return new Uint8Array(result.bytes);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Best-effort: detect a Drive resume the apply flow can attach.
 * Returns null when Drive is unavailable or no candidate matches.
 * An operator-supplied ref always wins (the caller can pass one).
 */
export async function resolveResumeRef(
  ctx: JobsContext,
  override: ApplicationDocumentRef | null | undefined,
): Promise<ApplicationDocumentRef | null> {
  if (override) return override;
  if (!ctx.google) return null;
  const lookup = await ctx.google.findResumeCandidates(
    ctx.config.applicant.resumeNameHint,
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
