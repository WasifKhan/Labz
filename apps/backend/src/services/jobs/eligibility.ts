import type { CanonicalJob } from "@waz/contracts";

import { classifyCompensation, type NormalizedCompensation } from "./salary.js";
import {
  jobCorpus,
  matchedKeywords,
  WASIF_PROFILE,
} from "./profile.js";

export const MIN_ELIGIBLE_COMPENSATION_CAD = 220_000;

export interface EngineeringRoleDecision {
  isEngineering: boolean;
  strongTitle: boolean;
  seniorOrLeadership: boolean;
  titleMatches: string[];
  negativeMatches: string[];
  reasons: string[];
  concerns: string[];
}

export interface SalaryThresholdDecision {
  status: "known_at_or_above_threshold" | "known_below_threshold" | "unknown";
  compensation: NormalizedCompensation;
  reasons: string[];
  concerns: string[];
}

export interface SkillAlignmentDecision {
  score: number;
  matchedKeywords: string[];
  strongUnknownSalaryFit: boolean;
  reasons: string[];
  concerns: string[];
}

export interface JobEligibilityDecision {
  eligible: boolean;
  reasonCode:
    | "eligible_known_salary"
    | "eligible_unknown_salary_strong_fit"
    | "blocked_company"
    | "non_engineering_role"
    | "junior_or_low_seniority"
    | "known_salary_below_threshold"
    | "unknown_salary_weak_fit";
  reasons: string[];
  concerns: string[];
  engineering: EngineeringRoleDecision;
  salary: SalaryThresholdDecision;
  alignment: SkillAlignmentDecision;
}

const ENGINEERING_TITLE_KEYWORDS = [
  ...WASIF_PROFILE.bullseyeTitles,
  ...WASIF_PROFILE.strongTitles,
  ...WASIF_PROFILE.acceptableTitles,
  "software engineer",
  "backend engineer",
  "back-end engineer",
  "full stack engineer",
  "full-stack engineer",
  "data engineer",
  "analytics engineer",
  "platform engineer",
  "infrastructure engineer",
  "distributed systems engineer",
  "search engineer",
  "ranking engineer",
  "personalization engineer",
  "recommender systems engineer",
  "nlp engineer",
  "machine learning scientist",
  "engineering lead",
  "engineering director",
  "director of engineering",
  "head of engineering",
];

const NON_ENGINEERING_TITLE_KEYWORDS = [
  ...WASIF_PROFILE.nonTargetTitles,
  "account executive",
  "account manager",
  "business development",
  "customer success",
  "customer support",
  "developer advocate",
  "evangelist",
  "general manager",
  "growth manager",
  "hr business partner",
  "human resources",
  "marketing",
  "operations",
  "people operations",
  "product manager",
  "product marketing",
  "product owner",
  "program manager",
  "project manager",
  "recruiter",
  "recruiting",
  "sales",
  "solution consultant",
  "solutions consultant",
  "talent acquisition",
];

const SENIORITY_KEYWORDS = [
  "senior",
  "sr.",
  "sr ",
  "staff",
  "principal",
  "lead",
  "manager",
  "director",
  "head of",
  "architect",
  "10+ years",
  "8+ years",
  "7+ years",
  "technical leadership",
  "engineering leadership",
  "people management",
];

const STRONG_ALIGNMENT_KEYWORDS: readonly string[] = [
  ...WASIF_PROFILE.agenticAiKeywords,
  ...WASIF_PROFILE.llmPlatformKeywords,
  ...WASIF_PROFILE.ragKeywords,
  ...WASIF_PROFILE.mlPlatformKeywords,
  ...WASIF_PROFILE.resumeSkills,
  ...WASIF_PROFILE.searchRankingKeywords,
  ...WASIF_PROFILE.adjacentLeadershipKeywords,
  "ai engineering",
  "aws",
  "backend engineering",
  "data infrastructure",
  "distributed systems",
  "fastapi",
  "machine learning",
  "natural language processing",
  "nlp",
  "personalization",
  "postgres",
  "postgresql",
  "production ml",
  "python",
  "ranking",
  "redis",
  "recommender systems",
  "search",
  "snowflake",
];

const BLOCKED_COMPANIES = new Set(["tilt"]);

export function detectEngineeringRole(job: CanonicalJob): EngineeringRoleDecision {
  const corpus = jobCorpus(job);
  const title = corpus.titleLower;
  const titleMatches = matchedKeywords(title, ENGINEERING_TITLE_KEYWORDS);
  const negativeMatches = matchedKeywords(title, NON_ENGINEERING_TITLE_KEYWORDS);
  const juniorMatches = matchedKeywords(title, WASIF_PROFILE.juniorTitles);
  const seniorMatches = matchedKeywords(
    `${title} ${corpus.summaryLower}`,
    SENIORITY_KEYWORDS,
  );
  const engineeringContextMatches = matchedKeywords(
    corpus.haystack,
    STRONG_ALIGNMENT_KEYWORDS,
  );
  const analystOverride =
    /\banalyst\b/.test(title) &&
    engineeringContextMatches.length >= 4 &&
    /(\bpython\b|distributed systems|data infrastructure|mlops|production ml)/.test(
      corpus.haystack,
    );
  const nonEngineering =
    negativeMatches.length > 0 &&
    !/analytics engineer|data engineer|software engineer|engineering manager/.test(
      title,
    ) &&
    !analystOverride;
  const strongTitle = titleMatches.length > 0;
  const isEngineering =
    !nonEngineering &&
    (strongTitle ||
      engineeringContextMatches.length >= 3 ||
      /\b(engineering manager|director of engineering|head of engineering)\b/.test(
        title,
      ));
  const seniorOrLeadership =
    seniorMatches.length > 0 ||
    matchedKeywords(corpus.haystack, WASIF_PROFILE.leadershipKeywords).length > 0;

  const reasons: string[] = [];
  const concerns: string[] = [];
  if (strongTitle) {
    reasons.push(`Engineering title signal: ${titleMatches.slice(0, 2).join(", ")}.`);
  }
  if (!strongTitle && engineeringContextMatches.length > 0) {
    reasons.push(
      `Engineering context signal: ${engineeringContextMatches.slice(0, 3).join(", ")}.`,
    );
  }
  if (seniorOrLeadership) reasons.push("Seniority / leadership signal present.");
  if (juniorMatches.length > 0) {
    concerns.push(`Junior or early-career signal: ${juniorMatches[0]}.`);
  }
  if (nonEngineering) {
    concerns.push(`Non-engineering title signal: ${negativeMatches[0]}.`);
  }
  if (!isEngineering) {
    concerns.push("No strong software, AI, data, platform, infrastructure, or technical leadership signal.");
  }

  return {
    isEngineering,
    strongTitle,
    seniorOrLeadership,
    titleMatches,
    negativeMatches: [...negativeMatches, ...juniorMatches],
    reasons,
    concerns,
  };
}

export function evaluateSalaryThreshold(job: CanonicalJob): SalaryThresholdDecision {
  const compensation = classifyCompensation(job, {
    targetCad: MIN_ELIGIBLE_COMPENSATION_CAD,
  });
  if (compensation.cadUpperPerYear === null) {
    return {
      status: "unknown",
      compensation,
      reasons: ["Salary is unknown; requires strong profile alignment."],
      concerns: [compensation.reasoning],
    };
  }
  if (compensation.cadUpperPerYear < MIN_ELIGIBLE_COMPENSATION_CAD) {
    return {
      status: "known_below_threshold",
      compensation,
      reasons: [],
      concerns: [
        `Known salary upper bound is below CAD ${formatCad(MIN_ELIGIBLE_COMPENSATION_CAD)}.`,
        compensation.reasoning,
      ],
    };
  }
  return {
    status: "known_at_or_above_threshold",
    compensation,
    reasons: [
      `Known salary upper bound meets CAD ${formatCad(MIN_ELIGIBLE_COMPENSATION_CAD)} minimum.`,
      compensation.reasoning,
    ],
    concerns: [],
  };
}

export function scoreKeywordAlignment(job: CanonicalJob): SkillAlignmentDecision {
  const corpus = jobCorpus(job);
  const matched = matchedKeywords(corpus.haystack, STRONG_ALIGNMENT_KEYWORDS);
  const seniority = matchedKeywords(corpus.haystack, SENIORITY_KEYWORDS);
  const titleBoost = matchedKeywords(corpus.titleLower, [
    ...WASIF_PROFILE.bullseyeTitles,
    ...WASIF_PROFILE.strongTitles,
  ]);
  const score =
    matched.length +
    Math.min(4, seniority.length) +
    titleBoost.length * 3;
  // A recognized senior AI/ML title (bullseye or strong tier in the
  // Wasif profile) is sufficient on its own. ATS feeds from
  // Greenhouse/Lever/Ashby rarely include salary OR a deep description
  // in the listing body, so requiring score ≥ 8 and ≥3 profile-keyword
  // hits was rejecting legitimate Anthropic/Cohere/Databricks/Inflection
  // postings. Fall back to the old strict rule when there's no
  // titleBoost — that keeps non-AI engineering postings from sneaking
  // through on unknown salary alone.
  const strongUnknownSalaryFit =
    titleBoost.length > 0 ||
    (score >= 8 && seniority.length > 0 && matched.length >= 3);
  const reasons: string[] = [];
  const concerns: string[] = [];
  if (matched.length > 0) {
    reasons.push(`Profile keywords: ${matched.slice(0, 6).join(", ")}.`);
  }
  if (seniority.length > 0) {
    reasons.push(`Seniority keywords: ${seniority.slice(0, 3).join(", ")}.`);
  }
  if (!strongUnknownSalaryFit) {
    concerns.push(
      "Unknown-salary fit is not strong enough without deeper Wasif-profile keyword alignment.",
    );
  }
  return {
    score,
    matchedKeywords: matched,
    strongUnknownSalaryFit,
    reasons,
    concerns,
  };
}

export function allowsUnknownSalary(
  engineering: EngineeringRoleDecision,
  alignment: SkillAlignmentDecision,
): boolean {
  // A bullseye/strong title ("head of ai", "director of ai", "staff
  // ml engineer", "principal ml engineer") is a seniority signal on
  // its own — these are de-facto leadership/staff roles that pay
  // toward the CAD 220K floor in this market. Without this branch, a
  // strong AI-leadership posting that just happens to omit the word
  // "senior" anywhere in the body gets filtered out at the eligibility
  // gate, which was one of the dominant causes of a sparse panel.
  const titleImpliesSeniority = engineering.titleMatches.some((m) =>
    SENIOR_BY_TITLE_KEYWORDS.has(m),
  );
  // ATS feeds almost never include salary in the listing body, so a
  // recognized senior engineering posting is allowed to clear the
  // unknown-salary gate on its own. The upstream `isEngineering` check
  // already requires either an engineering title match or ≥3
  // strong-alignment context keywords (AI, ML, python, aws, mlops,
  // ranking, recommender, etc.) before reaching this point, and the
  // seniority gate prunes mid-level roles. That's enough signal — a
  // stricter keyword floor here was filtering out legitimate
  // Anthropic/Cohere/Databricks/Inflection senior postings whose
  // public summary is too short to clear it.
  return (
    engineering.isEngineering &&
    (engineering.seniorOrLeadership || titleImpliesSeniority)
  );
}

const SENIOR_BY_TITLE_KEYWORDS = new Set<string>(
  [
    ...WASIF_PROFILE.bullseyeTitles,
    ...WASIF_PROFILE.strongTitles,
    "engineering lead",
    "engineering director",
    "director of engineering",
    "head of engineering",
  ].map((k) => k.toLowerCase()),
);

export function decideJobEligibility(job: CanonicalJob): JobEligibilityDecision {
  const engineering = detectEngineeringRole(job);
  const salary = evaluateSalaryThreshold(job);
  const alignment = scoreKeywordAlignment(job);
  const reasons = [
    ...engineering.reasons,
    ...salary.reasons,
    ...alignment.reasons,
  ];
  const concerns = [
    ...engineering.concerns,
    ...salary.concerns,
    ...alignment.concerns,
  ];

  if (BLOCKED_COMPANIES.has((job.company ?? "").trim().toLowerCase())) {
    concerns.unshift("Company is blocked by Wasif's current job-search rule: do not apply to Tilt.");
    return decision(false, "blocked_company");
  }
  if (!engineering.isEngineering) {
    return decision(false, "non_engineering_role");
  }
  if (engineering.negativeMatches.some((m) => WASIF_PROFILE.juniorTitles.includes(m))) {
    return decision(false, "junior_or_low_seniority");
  }
  if (salary.status === "known_below_threshold") {
    return decision(false, "known_salary_below_threshold");
  }
  if (salary.status === "unknown" && !allowsUnknownSalary(engineering, alignment)) {
    return decision(false, "unknown_salary_weak_fit");
  }
  return decision(
    true,
    salary.status === "unknown"
      ? "eligible_unknown_salary_strong_fit"
      : "eligible_known_salary",
  );

  function decision(
    eligible: boolean,
    reasonCode: JobEligibilityDecision["reasonCode"],
  ): JobEligibilityDecision {
    return {
      eligible,
      reasonCode,
      reasons,
      concerns,
      engineering,
      salary,
      alignment,
    };
  }
}

function formatCad(amount: number): string {
  return amount >= 1_000 ? `${Math.round(amount / 1_000)}K` : `${amount}`;
}
