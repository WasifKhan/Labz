import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPreparationRequest,
  JobProviderId,
} from "@waz/contracts";

import { isLikelyEmail, isLikelyUrl } from "./_jobid.js";

export function validatePrepareInput(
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

export function validateDocRef(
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

export function buildProviderPreview(
  provider: JobProviderId,
  jobTitle: string,
  input: ApplicationPreparationRequest,
): ApplicationPackage["providerPreview"] {
  const shape: Record<JobProviderId, string> = {
    greenhouse: "greenhouse:application",
    lever: "lever:application",
    ashby: "ashby:application",
    remotive: "remotive:external-apply",
    remoteok: "remoteok:external-apply",
    himalayas: "himalayas:external-apply",
    jobicy: "jobicy:external-apply",
    arbeitnow: "arbeitnow:external-apply",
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
