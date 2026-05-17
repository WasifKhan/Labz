import type { CanonicalJob, JobMatchScore, JobMatchTier } from "@waz/contracts";

import { classifyLocation, type LocationVerdict } from "./location.js";
import {
  anyKeyword,
  jobCorpus,
  matchedKeywords,
  WASIF_PROFILE,
} from "./profile.js";
import { classifyCompensation, type NormalizedCompensation } from "./salary.js";

/**
 * Profile-aware job ranking.
 *
 * Single entry point: `scoreCanonicalJob(job)` produces a structured
 * `JobMatchScore` carrying:
 *   - numeric score (0..100)
 *   - tier (`bullseye | strong | good | weak | reject`)
 *   - compensation + location verdicts (reused unchanged by the UI)
 *   - matchTags (short chips: "Agentic AI", "Remote Canada", …)
 *   - reasons (positive bullets — why we rank this highly)
 *   - concerns (negative bullets — caveats the operator should see)
 *   - summary (one-sentence human-readable explanation)
 *
 * The ranking is transparent: every signal is named, every score
 * contribution is computed in a discrete `+= N` step you can read in
 * one pass. This is a heuristic ranker — it does NOT call an LLM.
 *
 * Hard rejects are surfaced as `tier === "reject"` rather than dropped
 * from the result. The caller decides whether to filter, suppress, or
 * show with a banner. The default filter in the available endpoint
 * drops `reject` entries.
 */

export interface ScoreOptions {
  /** When false, location reject is downgraded to `weak` instead of `reject`. */
  hardRejectNonGta?: boolean;
  /** When false, junior-title reject is downgraded to `weak`. */
  hardRejectJunior?: boolean;
}

export function scoreCanonicalJob(
  job: CanonicalJob,
  opts: ScoreOptions = {},
): JobMatchScore {
  const hardRejectNonGta = opts.hardRejectNonGta ?? true;
  const hardRejectJunior = opts.hardRejectJunior ?? true;

  const corpus = jobCorpus(job);
  const titleLower = corpus.titleLower;
  const haystack = corpus.haystack;

  const compensation = classifyCompensation(job);
  const location = classifyLocation(job);

  const tags: string[] = [];
  const reasons: string[] = [];
  const concerns: string[] = [];
  let score = 0;
  let seniorityMatch = 0;
  let skillMatch = 0;
  let leadershipMatch = 0;

  // -------- Title / seniority signals -------------------------------
  // Title gives us our biggest single signal, but is never the sole
  // gate. We boost based on the strongest matching tier and also count
  // non-target / junior matches as a separate gate.
  const isJunior = anyKeyword(titleLower, WASIF_PROFILE.juniorTitles);
  const isNonTarget = anyKeyword(titleLower, WASIF_PROFILE.nonTargetTitles);
  const bullseyeMatch = matchedKeywords(titleLower, WASIF_PROFILE.bullseyeTitles);
  const strongMatch = matchedKeywords(titleLower, WASIF_PROFILE.strongTitles);
  const acceptableMatch = matchedKeywords(
    titleLower,
    WASIF_PROFILE.acceptableTitles,
  );

  let titleTier: "bullseye" | "strong" | "acceptable" | "weak" = "weak";
  if (bullseyeMatch.length > 0) {
    titleTier = "bullseye";
    score += 35;
    seniorityMatch += 35;
    reasons.push(`Title matches bullseye role: "${bullseyeMatch[0]}".`);
    tags.push("Bullseye title");
  } else if (strongMatch.length > 0) {
    titleTier = "strong";
    score += 25;
    seniorityMatch += 25;
    reasons.push(`Title matches strong role: "${strongMatch[0]}".`);
    tags.push("Senior AI title");
  } else if (acceptableMatch.length > 0) {
    titleTier = "acceptable";
    score += 15;
    seniorityMatch += 15;
    reasons.push(`Title matches acceptable role: "${acceptableMatch[0]}".`);
  } else {
    // No title match — we'll lean entirely on description-level signals.
    concerns.push(
      "Title has no direct AI/ML/leadership match; relying on description signals.",
    );
  }

  // -------- Domain / agentic-AI signals -----------------------------
  const agenticMatches = matchedKeywords(haystack, WASIF_PROFILE.agenticAiKeywords);
  if (agenticMatches.length > 0) {
    const boost = Math.min(20, 6 + agenticMatches.length * 3);
    score += boost;
    skillMatch += boost;
    reasons.push(`Agentic AI signals: ${agenticMatches.slice(0, 3).join(", ")}.`);
    tags.push("Agentic AI");
  }
  const llmMatches = matchedKeywords(haystack, WASIF_PROFILE.llmPlatformKeywords);
  if (llmMatches.length > 0) {
    const boost = Math.min(15, 4 + llmMatches.length * 2);
    score += boost;
    skillMatch += boost;
    reasons.push(`LLM / platform signals: ${llmMatches.slice(0, 3).join(", ")}.`);
    tags.push("LLM Platform");
  }
  const ragMatches = matchedKeywords(haystack, WASIF_PROFILE.ragKeywords);
  if (ragMatches.length > 0) {
    const boost = Math.min(8, 3 + ragMatches.length * 2);
    score += boost;
    skillMatch += boost;
    reasons.push(`RAG signals: ${ragMatches.slice(0, 3).join(", ")}.`);
    tags.push("RAG");
  }
  const mlPlatformMatches = matchedKeywords(
    haystack,
    WASIF_PROFILE.mlPlatformKeywords,
  );
  if (mlPlatformMatches.length > 0) {
    const boost = Math.min(10, 3 + mlPlatformMatches.length * 2);
    score += boost;
    skillMatch += boost;
    reasons.push(`ML platform signals: ${mlPlatformMatches.slice(0, 3).join(", ")}.`);
    tags.push("ML Platform");
  }
  const searchRankingMatches = matchedKeywords(
    haystack,
    WASIF_PROFILE.searchRankingKeywords,
  );
  if (searchRankingMatches.length > 0) {
    const boost = Math.min(10, 4 + searchRankingMatches.length * 2);
    score += boost;
    skillMatch += boost;
    reasons.push(
      `Search/ranking/recommendation signals: ${searchRankingMatches.slice(0, 3).join(", ")}.`,
    );
    tags.push("Search/Ranking");
  }

  // -------- Leadership / staff-IC signals ---------------------------
  const leadershipMatches = matchedKeywords(
    haystack,
    WASIF_PROFILE.leadershipKeywords,
  );
  const titleSignalsLeadership =
    /\b(manager|director|head of|lead|leader|principal|staff)\b/.test(titleLower);
  if (leadershipMatches.length > 0 || titleSignalsLeadership) {
    const boost = titleSignalsLeadership ? 12 : 7;
    score += boost;
    leadershipMatch += boost;
    if (titleSignalsLeadership) tags.push("Leadership");
    else tags.push("Mentorship / lead");
    reasons.push(
      titleSignalsLeadership
        ? "Title carries leadership / staff-IC ownership."
        : `Leadership ownership in description: ${leadershipMatches.slice(0, 2).join(", ")}.`,
    );
  }
  const adjacentLeadershipMatches = matchedKeywords(
    haystack,
    WASIF_PROFILE.adjacentLeadershipKeywords,
  );
  if (adjacentLeadershipMatches.length > 0) {
    const boost = Math.min(8, 3 + adjacentLeadershipMatches.length * 2);
    score += boost;
    leadershipMatch += boost;
    reasons.push(
      `Adjacent engineering leadership signals: ${adjacentLeadershipMatches.slice(0, 3).join(", ")}.`,
    );
    tags.push("Engineering leadership");
  }

  // -------- Compensation fit ----------------------------------------
  switch (compensation.fit) {
    case "confirmed_above_target":
      score += 15;
      tags.push("Confirmed comp");
      reasons.push(compensation.reasoning);
      break;
    case "likely_above_target":
      score += 8;
      tags.push("Comp likely OK");
      reasons.push(compensation.reasoning);
      break;
    case "unknown_salary":
      // Promote to plausible iff the role is senior enough.
      if (titleTier === "bullseye" || titleTier === "strong" || titleSignalsLeadership) {
        score += 2;
        tags.push("Comp not listed");
        concerns.push(
          "Salary not listed — but senior/leadership roles in this band " +
            "typically meet the CAD 220K minimum. Worth asking the recruiter.",
        );
      } else {
        concerns.push("Salary not listed and seniority signals are mixed.");
      }
      break;
    case "below_target":
      score -= 10;
      concerns.push(compensation.reasoning);
      tags.push("Comp below target");
      break;
    case "clearly_too_low":
      score -= 25;
      concerns.push(compensation.reasoning);
      tags.push("Comp far below target");
      break;
    case "unknown_salary_but_plausible":
      // Reserved for future use (the salary module doesn't emit this
      // itself); handled identically to plausible.
      score += 4;
      tags.push("Comp not listed");
      break;
  }
  const compensationForOutput = { ...compensation };
  if (
    compensation.fit === "unknown_salary" &&
    (titleTier === "bullseye" ||
      titleTier === "strong" ||
      titleSignalsLeadership ||
      skillMatch >= 18)
  ) {
    compensationForOutput.fit = "unknown_salary_but_plausible";
    compensationForOutput.confidence = "unknown_but_likely_high";
  }

  // -------- Location fit --------------------------------------------
  switch (location.fit) {
    case "remote_preferred":
      score += 12;
      tags.push(location.inGta ? "Remote GTA" : "Remote Canada/USA");
      reasons.push(location.reasoning);
      break;
    case "remote_acceptable":
      score += 5;
      tags.push("Remote");
      reasons.push(location.reasoning);
      break;
    case "gta_hybrid_or_onsite":
      score += 8;
      tags.push("GTA hybrid/on-site");
      reasons.push(location.reasoning);
      break;
    case "location_unclear":
      concerns.push(location.reasoning);
      break;
    case "non_gta_onsite_reject":
      score -= 40;
      concerns.push(location.reasoning);
      tags.push("Wrong location");
      break;
  }

  // -------- Recency --------------------------------------------------
  if (job.postedAt) {
    const ageDays = ageInDays(job.postedAt);
    if (ageDays !== null) {
      if (ageDays <= 14) {
        score += 4;
        tags.push("Fresh");
      } else if (ageDays >= 60) {
        score -= 3;
        concerns.push(`Posted ${Math.round(ageDays)} days ago — may be stale.`);
      }
    }
  }

  // -------- Negative gates ------------------------------------------
  let mustReject = false;
  let rejectReason: string | null = null;
  if (isJunior) {
    score -= 60;
    concerns.push("Title is junior / intern / entry-level — rejected.");
    if (hardRejectJunior) {
      mustReject = true;
      rejectReason = "Junior/intern role.";
    }
  }
  if (isNonTarget) {
    score -= 30;
    concerns.push(
      "Title looks like a non-target role (data/BI analyst, sales, support).",
    );
  }
  if (location.fit === "non_gta_onsite_reject" && hardRejectNonGta) {
    mustReject = true;
    rejectReason = "Hybrid/on-site outside the GTA.";
  }
  if (compensation.fit === "clearly_too_low") {
    mustReject = true;
    rejectReason = "Compensation clearly far below target.";
  }

  // -------- Wasif core-profile combo --------------------------------
  // Operator invariant (root CLAUDE.md §1): a posting that pays toward
  // the CAD 220K minimum AND is an AI-related role AND is GTA-based or
  // remote-friendly is ALWAYS at least a strong match. Codify it here
  // so single-signal misses (e.g. an "ML Engineer" title that lands
  // only at the acceptable tier) can't drag the verdict to weak when
  // the other two signals are present.
  const compAtOrAboveTarget =
    compensation.fit === "confirmed_above_target" ||
    compensation.fit === "likely_above_target";
  const aiSignalPresent =
    titleTier !== "weak" ||
    agenticMatches.length > 0 ||
    llmMatches.length > 0 ||
    ragMatches.length > 0 ||
    mlPlatformMatches.length > 0;
  const locationOk =
    location.fit === "remote_preferred" ||
    location.fit === "remote_acceptable" ||
    location.fit === "gta_hybrid_or_onsite" ||
    location.inGta;
  const coreProfileCombo =
    compAtOrAboveTarget &&
    aiSignalPresent &&
    locationOk &&
    !mustReject &&
    !isNonTarget &&
    !isJunior;
  if (coreProfileCombo) {
    if (score < 60) score = 60;
    tags.push("Core profile combo");
    reasons.push(
      "Core profile combo: pays toward CAD 220K, AI-related, GTA/remote — promoted to strong by default.",
    );
  }

  // -------- Final clamp + tiering -----------------------------------
  if (score < 0) score = 0;
  if (score > 100) score = 100;

  let tier: JobMatchTier;
  if (mustReject) tier = "reject";
  else if (score >= 75) tier = "bullseye";
  else if (score >= 60) tier = "strong";
  else if (score >= 40) tier = "good";
  else tier = "weak";

  if (mustReject && rejectReason) {
    concerns.unshift(`Rejected: ${rejectReason}`);
  }

  const summary = buildSummary({
    tier,
    titleTier,
    compensation,
    location,
    bullseye: bullseyeMatch[0] ?? null,
    strong: strongMatch[0] ?? null,
    acceptable: acceptableMatch[0] ?? null,
    rejectReason,
  });

  return {
    score,
    tier,
    summary,
    reasons,
    concerns,
    tags: dedupePreserving(tags),
    seniorityMatch: clampScore(seniorityMatch),
    geographyMatch: locationScore(location.fit),
    compensationMatch: compensationScore(compensationForOutput.fit),
    skillMatch: clampScore(skillMatch),
    leadershipMatch: clampScore(leadershipMatch),
    reasonForInclusion: tier === "reject" ? null : reasons[0] ?? summary,
    reasonForExclusion: tier === "reject" ? rejectReason ?? concerns[0] ?? summary : null,
    compensation: {
      fit: compensationForOutput.fit,
      cadUpperPerYear: compensationForOutput.cadUpperPerYear,
      cadMidpointPerYear: compensationForOutput.cadMidpointPerYear,
      sourceCurrency: compensationForOutput.sourceCurrency,
      sourcePeriod: compensationForOutput.sourcePeriod,
      confidence: compensationForOutput.confidence,
      reasoning: compensationForOutput.reasoning,
    },
    location: {
      fit: location.fit,
      category: location.category,
      isRemote: location.isRemote,
      inGta: location.inGta,
      reasoning: location.reasoning,
    },
  };
}

function clampScore(value: number): number {
  if (value <= 0) return 0;
  if (value >= 100) return 100;
  return Math.round(value);
}

function locationScore(fit: LocationVerdict["fit"]): number {
  switch (fit) {
    case "remote_preferred":
      return 100;
    case "gta_hybrid_or_onsite":
      return 90;
    case "remote_acceptable":
      return 70;
    case "location_unclear":
      return 35;
    case "non_gta_onsite_reject":
      return 0;
  }
}

function compensationScore(fit: NormalizedCompensation["fit"]): number {
  switch (fit) {
    case "confirmed_above_target":
      return 100;
    case "likely_above_target":
      return 85;
    case "unknown_salary_but_plausible":
      return 65;
    case "unknown_salary":
      return 35;
    case "below_target":
      return 10;
    case "clearly_too_low":
      return 0;
  }
}

function buildSummary(args: {
  tier: JobMatchTier;
  titleTier: "bullseye" | "strong" | "acceptable" | "weak";
  compensation: NormalizedCompensation;
  location: LocationVerdict;
  bullseye: string | null;
  strong: string | null;
  acceptable: string | null;
  rejectReason: string | null;
}): string {
  if (args.tier === "reject") {
    return `Rejected — ${args.rejectReason ?? "did not pass hard filters"}.`;
  }
  const titleBit = args.bullseye
    ? `bullseye agentic/leadership match ("${args.bullseye}")`
    : args.strong
      ? `strong staff/principal AI match ("${args.strong}")`
      : args.acceptable
        ? `acceptable senior AI match ("${args.acceptable}")`
        : "no direct title match — relying on description";
  const compBit =
    args.compensation.fit === "confirmed_above_target"
      ? "comp confirmed above target"
      : args.compensation.fit === "likely_above_target"
        ? "comp likely above target"
        : args.compensation.fit === "unknown_salary"
          ? "salary unknown"
          : args.compensation.fit === "below_target"
            ? "comp below target"
            : args.compensation.fit === "clearly_too_low"
              ? "comp far below target"
              : "salary unknown but plausible";
  const locBit =
    args.location.fit === "remote_preferred"
      ? "remote Canada/USA"
      : args.location.fit === "remote_acceptable"
        ? "remote worldwide"
        : args.location.fit === "gta_hybrid_or_onsite"
          ? "GTA-based"
          : args.location.fit === "location_unclear"
            ? "location unclear"
            : "non-GTA on-site";
  const tierLabel: Record<JobMatchTier, string> = {
    bullseye: "Strong match",
    strong: "Strong match",
    good: "Good match",
    weak: "Weak match",
    reject: "Rejected",
  };
  return `${tierLabel[args.tier]}: ${titleBit}; ${compBit}; ${locBit}.`;
}

function ageInDays(iso: string): number | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return (Date.now() - t) / (1000 * 60 * 60 * 24);
}

function dedupePreserving<T>(arr: readonly T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const v of arr) {
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}
