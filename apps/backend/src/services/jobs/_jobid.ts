import type { JobProviderId } from "@waz/contracts";

import { ValidationError } from "../../errors.js";

export function clamp(v: number, lo: number, hi: number): number {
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
  if (
    provider !== "greenhouse" &&
    provider !== "lever" &&
    provider !== "ashby" &&
    provider !== "remotive" &&
    provider !== "remoteok" &&
    provider !== "himalayas" &&
    provider !== "jobicy" &&
    provider !== "arbeitnow"
  ) {
    throw new ValidationError(`Unsupported provider "${provider}".`);
  }
  if (externalId.length === 0) {
    throw new ValidationError("jobId is missing the external id segment.");
  }
  return { provider, externalId };
}

export function isLikelyUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function isLikelyEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
