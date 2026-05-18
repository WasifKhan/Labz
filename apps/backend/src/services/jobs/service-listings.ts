import type {
  AvailableJobsResponse,
  CanonicalJob,
  JobDetailResponse,
  JobListing,
  JobListingsResponse,
} from "@waz/contracts";

import { NotFoundError } from "../../errors.js";

import { decideJobEligibility, type JobEligibilityDecision } from "./eligibility.js";
import {
  rerankJobsWithLlm,
  type LlmRelevanceReport,
} from "./llm-relevance.js";
import { matchesDismissRule } from "./dismiss-rules.js";
import { scoreCanonicalJob } from "./ranking.js";
import { clamp, parseJobId } from "./_jobid.js";
import {
  allowJobsAction,
  AVAILABLE_DISCOVERY_OVERFETCH_FACTOR,
  MAX_AVAILABLE_DISCOVERY_PER_PROVIDER,
  MAX_LIVE_POSTING_AGE_DAYS,
  TARGET_AVAILABLE_JOBS,
  isUnavailableByFreshness,
  rejectionLogJob,
  type JobsContext,
} from "./_service-deps.js";

export async function sampleListings(
  ctx: JobsContext,
  perProvider = 1,
): Promise<JobListingsResponse> {
  allowJobsAction("jobs.listings.read");
  const limit = clamp(perProvider, 1, 10);
  const all: JobListing[] = [];
  let liveFetchUsed = false;
  for (const provider of ctx.providers.values()) {
    const { listings, liveFetchUsed: live, fetchNote } = await provider.listJobs(limit);
    if (live) liveFetchUsed = true;
    ctx.audit.append({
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

export async function jobDetail(
  ctx: JobsContext,
  jobId: string,
): Promise<JobDetailResponse> {
  allowJobsAction("jobs.detail.read");
  const { provider, externalId } = parseJobId(jobId);
  const p = ctx.providers.get(provider);
  if (!p) {
    throw new NotFoundError(`Unknown provider "${provider}".`);
  }
  const result = await p.getJob(externalId);
  ctx.audit.append({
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

export async function listAvailableJobs(
  ctx: JobsContext,
  perProvider = TARGET_AVAILABLE_JOBS,
): Promise<AvailableJobsResponse> {
  allowJobsAction("jobs.available.read");
  const targetCount = clamp(perProvider, TARGET_AVAILABLE_JOBS, 50);
  const discoveryPerProvider = clamp(
    targetCount * AVAILABLE_DISCOVERY_OVERFETCH_FACTOR,
    TARGET_AVAILABLE_JOBS,
    MAX_AVAILABLE_DISCOVERY_PER_PROVIDER,
  );
  const refresh = await ctx.discovery.refreshAll(discoveryPerProvider);
  const applied = ctx.attempts.liveCanonicalJobIds();
  const dismissedIds = ctx.dismissed.dismissedCanonicalJobIds();
  const dismissedHashes = ctx.dismissed.dismissedCanonicalHashes();
  const excluded = new Set<string>(applied);
  for (const id of dismissedIds) excluded.add(id);
  let available = ctx.canonical.listAvailable(excluded);
  // The canonical store is durable, so it can contain rows from a
  // previously configured source. The active feed must reflect the
  // currently configured provider set; otherwise old company-slug
  // rows can leak back after switching to broad discovery.
  available = available.filter((j) =>
    j.sources.some((s) => ctx.providers.has(s.provider)),
  );
  // When live fetch is on, drop canonical rows whose only sources are
  // fixtures. These linger in the store after switching from
  // JOB_BOARDS_LIVE=false to true and pollute the live panel with
  // demo data. A row that's been re-discovered live keeps at least
  // one non-fixture source and survives.
  if (ctx.config.jobs.liveFetch) {
    available = available.filter((j) => j.sources.some((s) => !s.fixture));
  }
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
  const activeRules = ctx.rules.listAll();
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
    ctx.audit.append({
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
  auditEligibilityDecisions(ctx, eligibilityRows);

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
  const llmResult = await rerankWithLlmIfAvailable(ctx, scored);
  const finalScored = llmResult.rows;
  let kept: ScoredRow[] = finalScored.filter((j) => j.match.tier !== "reject");
  const rankRejectedCount = eligibilityRejected.length + scored.length - kept.length;
  // Sort by score descending. Ties break by recency (the canonical
  // list is already returned in `updated_at DESC` order, so a stable
  // sort preserves recency within tied score buckets).
  kept.sort((a, b) => b.match.score - a.match.score);
  const companyCapSuppressedCount = 0;
  auditAvailableSummary(ctx, {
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

function auditEligibilityDecisions(
  ctx: JobsContext,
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
  ctx.audit.append({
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

function auditAvailableSummary(
  ctx: JobsContext,
  args: {
    refreshFetched: number;
    refreshedByProvider: Record<string, JobListing[]>;
    afterAppliedDismissedRule: number;
    staleSuppressedCount: number;
    eligibilityRows: Array<{ job: CanonicalJob; eligibility: JobEligibilityDecision }>;
    scored: Array<CanonicalJob & { match: ReturnType<typeof scoreCanonicalJob> }>;
    kept: Array<CanonicalJob & { match: ReturnType<typeof scoreCanonicalJob> }>;
    llmRelevance: LlmRelevanceReport;
  },
): void {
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
  ctx.audit.append({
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

async function rerankWithLlmIfAvailable<
  T extends CanonicalJob & { match: ReturnType<typeof scoreCanonicalJob> },
>(ctx: JobsContext, rows: T[]): Promise<{ rows: T[]; report: LlmRelevanceReport }> {
  if (!ctx.llm?.isConfigured()) {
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
  allowJobsAction("jobs.relevance.llm.score");
  const result = await rerankJobsWithLlm({
    rows,
    llm: ctx.llm,
    model: ctx.config.llm.openaiModel,
    timeoutMs: ctx.config.llm.openaiTimeoutMs,
  });
  ctx.audit.append({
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
