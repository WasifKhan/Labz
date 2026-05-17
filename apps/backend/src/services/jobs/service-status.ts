import type { JobProviderStatus, JobProviderStatusResponse } from "@waz/contracts";

import { buildGmailValidator } from "./gmail-validator.js";
import { allowJobsAction, type JobsContext } from "./_service-deps.js";
import type { ValidationProbe } from "./application-runner.js";

export function providerCount(ctx: JobsContext): number {
  return ctx.providers.size;
}

export function liveModeEnabled(ctx: JobsContext): boolean {
  return ctx.config.jobs.liveFetch;
}

export async function status(ctx: JobsContext): Promise<JobProviderStatusResponse> {
  allowJobsAction("jobs.providers.status");
  const providers: JobProviderStatus[] = [];
  for (const provider of ctx.providers.values()) {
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
  ctx.audit.append({
    actor: "backend.services.jobs",
    actionClass: "jobs.providers.status",
    riskClass: "low",
    reversibility: "reversible",
    target: "jobs:providers",
    outcome: "success",
    detail: {
      providerCount: providers.length,
      liveMode: ctx.config.jobs.liveFetch,
    },
  });
  return {
    providers,
    anyReady,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Build the validation probe the runner uses for its post-submit
 * channel. Currently composes a single secondary check — Gmail
 * confirmation — and reports `deferred` when Gmail isn't connected.
 * Future per-provider+account ADRs would add a wire-level probe
 * here before the Gmail fallback.
 */
export function validationProbe(ctx: JobsContext): ValidationProbe {
  return buildGmailValidator(ctx.google);
}
