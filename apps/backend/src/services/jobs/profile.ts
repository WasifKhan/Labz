import type { CanonicalJob } from "@waz/contracts";

/**
 * Centralized profile-derived ranking signals for Wasif.
 *
 * The root CLAUDE.md establishes there is one user — Wasif. Rather than
 * inlining the resume into scattered scoring code, this module
 * publishes a single typed profile + a small set of helpers other
 * modules consume:
 *
 *   - `WASIF_PROFILE` — the durable, edit-here-once profile.
 *   - `TARGET_TITLES`, `SENIORITY_KEYWORDS`, etc — keyword tables the
 *     ranking engine reads.
 *   - Helper functions for matching keywords against a job.
 *
 * Future enhancement: drive these tables from a persisted preference
 * store rather than a const file, so Wasif can tune them at runtime.
 * For now the const file is the source of truth — every consumer
 * imports from here, never from a hard-coded string elsewhere.
 */

/**
 * Preferred compensation target. Roles above this band rank better.
 * The hard floor is intentionally lower and lives in eligibility.ts.
 */
export const COMPENSATION_TARGET_CAD = 250_000;

/**
 * Currency → CAD conversion. Best-effort fixed rates. We intentionally
 * choose rates that slightly *under-convert* foreign currencies into
 * CAD (e.g. 1 USD ≈ 1.35 CAD), so a borderline USD posting is more
 * likely to be classified `likely_above_target` than missed entirely.
 * The numbers do NOT need to be live — the ranking is robust to ±10%
 * drift. When a posting is borderline, we surface the source currency
 * in the reasoning so a human can sanity-check.
 */
export const CURRENCY_TO_CAD: Record<string, number> = {
  CAD: 1.0,
  USD: 1.35,
  EUR: 1.47,
  GBP: 1.7,
  AUD: 0.9,
  CHF: 1.5,
  // Anything else falls through `1.0` — we surface the raw display
  // string in the reasoning so the operator can spot the mismatch.
};

/** A Wasif-shaped role profile. */
export interface ApplicantProfile {
  /** Evidence used to refresh the profile. Do not put raw resume text here. */
  sourceEvidence: {
    generatedAt: string;
    llmAssisted: boolean;
    driveDocuments: readonly string[];
    summary: string;
  };
  /** Title fragments the ranking engine should treat as bullseye matches. */
  bullseyeTitles: readonly string[];
  /** Title fragments that are a strong match (one rung off bullseye). */
  strongTitles: readonly string[];
  /** Title fragments that are an acceptable match (e.g. senior IC AI roles). */
  acceptableTitles: readonly string[];
  /** Junior / disqualifying title fragments — hard rejects. */
  juniorTitles: readonly string[];
  /** Title fragments that signal a non-target domain (data-analyst-only, BI). */
  nonTargetTitles: readonly string[];
  /** Domain keywords (description-level signals). */
  agenticAiKeywords: readonly string[];
  llmPlatformKeywords: readonly string[];
  ragKeywords: readonly string[];
  mlPlatformKeywords: readonly string[];
  leadershipKeywords: readonly string[];
  adjacentLeadershipKeywords: readonly string[];
  searchRankingKeywords: readonly string[];
  /** Comma-separated short skills the resume centers on; used for tag matching. */
  resumeSkills: readonly string[];
  /** Comp threshold in CAD. */
  compensationMinCad: number;
  /** Location preferences. */
  gtaCities: readonly string[];
  northAmericaTokens: readonly string[];
  /** Optional resume bullet excerpts the ranking engine can fuzz-match against. */
  resumeSummary: string;
}

/**
 * Wasif's profile. Edit here when the resume changes; downstream
 * ranking honours it automatically. Tables are intentionally generous
 * in lowercase so the matcher can run case-insensitive on free text.
 */
export const WASIF_PROFILE: ApplicantProfile = {
  sourceEvidence: {
    generatedAt: "2026-05-17",
    llmAssisted: true,
    driveDocuments: [
      "Wasif Khan Resume (AI Lead)",
      "Wasif Khan Resume (Optimized)",
      "Wasif Khan Resume",
      "Facts",
    ],
    summary:
      "Drive review found a current AI Lead / Head of AI profile in Toronto with " +
      "10+ years across agentic AI, LLM platforms, real-time recommendations, " +
      "MLOps, team leadership, cloud AI infrastructure, and staff-level ML roles. " +
      "Compensation evidence and current instructions support CAD 250K preferred " +
      "with CAD 220K as the hard floor.",
  },
  bullseyeTitles: [
    "agentic ai manager",
    "agentic ai lead",
    "ai engineering manager",
    "ai engineering leader",
    "engineering manager, ai",
    "engineering manager ai",
    "manager, ai",
    "ai manager",
    "head of ai",
    "director of ai",
    "director, ai",
    "director of machine learning",
    "director, machine learning",
    "ai lead",
    "applied ai lead",
    "generative ai lead",
    "ml platform lead",
    "manager, generative ai",
    "manager, machine learning",
    "manager, applied ml",
    "manager, applied ai",
    "director of ai engineering",
    "director, ai engineering",
    "head of machine learning",
    "head of ml",
    "head of applied ai",
    "vp ai",
    "vp of ai",
    "vp machine learning",
    "ai platform director",
  ],
  strongTitles: [
    "staff ml engineer",
    "staff machine learning engineer",
    "staff ai engineer",
    "staff generative ai engineer",
    "principal ml engineer",
    "principal ai engineer",
    "llm platform engineer",
    "ai platform engineer",
    "ai infrastructure engineer",
    "ai solutions architect",
    "multi-agent systems engineer",
    "agentic workflow engineer",
    "ai agents engineer",
    "applied ml manager",
    "rag engineer",
    "ai automation lead",
    "software engineering manager, ai",
    "staff applied ai engineer",
    "staff applied ml engineer",
    "principal machine learning engineer",
    "principal applied ai engineer",
    "principal applied ml engineer",
    "principal llm engineer",
    "principal software engineer, ai",
    "staff software engineer, ai",
    "staff software engineer, machine learning",
    "staff software engineer, ml",
    "staff engineer, search",
    "staff engineer, ranking",
    "staff engineer, personalization",
    "staff engineer, recommendations",
    "principal engineer, search",
    "principal engineer, ranking",
    "principal engineer, personalization",
    "principal engineer, recommendations",
  ],
  acceptableTitles: [
    "senior ai engineer",
    "senior machine learning engineer",
    "senior ml engineer",
    "senior generative ai engineer",
    "senior llm engineer",
    "llm engineer",
    "machine learning engineer",
    "ml engineer",
    "ai engineer",
    "engineering manager",
    "senior staff engineer",
    "principal engineer",
    "senior software engineer",
    "tech lead",
    "applied ai engineer",
    "applied scientist",
    "software engineer, ai",
    "software engineer, machine learning",
    "software engineer, ml",
    "machine learning platform engineer",
    "search engineer",
    "ranking engineer",
    "personalization engineer",
    "recommendations engineer",
    "recommender systems engineer",
  ],
  juniorTitles: [
    "intern",
    "internship",
    "co-op",
    "coop",
    "junior",
    "graduate",
    "entry level",
    "entry-level",
    "associate engineer",
    "associate software engineer",
    "associate ml engineer",
    "early career",
    "new grad",
  ],
  nonTargetTitles: [
    "data analyst",
    "business analyst",
    "bi analyst",
    "marketing analyst",
    "sales engineer",
    "sales development",
    "support engineer",
    "qa analyst",
    "qa engineer",
    "customer success",
    "prompt writer",
    "prompt content",
    "content moderator",
  ],
  agenticAiKeywords: [
    "agentic",
    "ai agent",
    "ai agents",
    "multi-agent",
    "multi agent",
    "autonomous agent",
    "tool use",
    "tool-use",
    "function calling",
    "mcp",
    "model context protocol",
    "orchestration",
    "workflow automation",
    "ai copilot",
    "copilot",
    "agent framework",
    "langchain",
    "langgraph",
    "crewai",
    "autogen",
  ],
  llmPlatformKeywords: [
    "llm",
    "large language model",
    "gpt",
    "claude",
    "gemini",
    "llama",
    "mistral",
    "mixtral",
    "deepseek",
    "fine-tuning",
    "fine tuning",
    "rlhf",
    "lora",
    "qlora",
    "prompt engineering",
    "prompt-engineering",
    "llm evaluation",
    "llm eval",
    "evals",
    "inference",
    "model serving",
    "ml platform",
    "agent platform",
    "ai native",
    "genai",
    "generative ai",
    "model evaluation",
    "prompt optimization",
  ],
  ragKeywords: [
    "rag",
    "retrieval augmented",
    "retrieval-augmented",
    "vector database",
    "vector db",
    "embeddings",
    "semantic search",
    "hybrid search",
    "retrieval",
    "reranking",
    "re-ranking",
  ],
  mlPlatformKeywords: [
    "mlops",
    "ml ops",
    "model serving",
    "feature store",
    "recommendation",
    "recommender",
    "real-time ml",
    "real time ml",
    "ai infrastructure",
    "ml infrastructure",
    "model deployment",
    "model registry",
    "kubeflow",
    "ray",
    "sagemaker",
    "vertex ai",
    "snowflake",
    "databricks",
    "kafka",
    "feature engineering",
    "model monitoring",
    "observability",
    "evaluation framework",
    "gpu",
    "distributed training",
  ],
  leadershipKeywords: [
    "manage",
    "manager",
    "leadership",
    "lead a team",
    "lead the team",
    "lead engineers",
    "people management",
    "people leader",
    "hiring",
    "mentor",
    "coach",
    "team lead",
    "technical leadership",
    "engineering leader",
    "head of",
    "director of",
  ],
  adjacentLeadershipKeywords: [
    "director of engineering",
    "engineering director",
    "head of engineering",
    "vp engineering",
    "engineering manager",
    "platform engineering",
    "data platform",
    "ai strategy",
    "technical roadmap",
    "roadmap",
    "cross-functional",
    "stakeholder",
  ],
  searchRankingKeywords: [
    "ranking",
    "search ranking",
    "recommendation",
    "recommendations",
    "recommender",
    "recommender systems",
    "personalization",
    "personalisation",
    "retrieval",
    "semantic search",
    "news ranking",
    "feed ranking",
    "ads ranking",
    "marketplace ranking",
  ],
  resumeSkills: [
    "ai",
    "ml",
    "llm",
    "generative ai",
    "agentic ai",
    "rag",
    "mcp",
    "claude",
    "gpt",
    "gemini",
    "llama",
    "mixtral",
    "deepseek",
    "fine-tuning",
    "rlhf",
    "lora",
    "qlora",
    "real-time recommendations",
    "recommender systems",
    "recommendation systems",
    "ranking",
    "search",
    "personalization",
    "mlops",
    "ml platform",
    "ai platform",
    "ai infrastructure",
    "aws",
    "gcp",
    "azure",
    "python",
    "kubernetes",
    "terraform",
    "snowflake",
    "redis",
    "postgresql",
    "databricks",
    "kafka",
    "mlflow",
    "kubeflow",
    "pytorch",
    "tensorflow",
  ],
  compensationMinCad: COMPENSATION_TARGET_CAD,
  gtaCities: [
    "toronto",
    "north york",
    "scarborough",
    "etobicoke",
    "mississauga",
    "brampton",
    "markham",
    "vaughan",
    "richmond hill",
    "oakville",
    "burlington",
    "ajax",
    "pickering",
    "whitby",
    "oshawa",
    "milton",
    "halton",
    "york region",
    "peel region",
    "durham region",
    "gta",
    "greater toronto",
  ],
  northAmericaTokens: [
    "canada",
    "usa",
    "united states",
    "u.s.",
    "u.s",
    "us-only",
    "north america",
    "americas",
    "north american",
    "canadian",
    "american",
  ],
  resumeSummary:
    "AI Lead / Staff Generative AI Engineer with 10+ years building " +
    "production AI/ML systems. Leadership of ML/AI teams. Agentic AI, " +
    "multi-agent orchestration, MCP, LLM ecosystem (Claude, GPT, " +
    "Gemini, Llama, Mixtral, DeepSeek), RAG pipelines, fine-tuning, " +
    "RLHF, LoRA/QLoRA, real-time recommendation systems, MLOps and " +
    "model serving, cloud architecture across AWS/GCP/Azure. " +
    "Senior IC and management capability. Toronto/GTA. Remote-friendly. " +
    "Preferred compensation threshold CAD 250K; hard floor CAD 220K.",
};

/**
 * Pre-lowercased corpus the matchers consume. Cheap to compute, but we
 * memoize on the canonical id so a single discovery refresh doesn't
 * re-lowercase the same description N times.
 */
const corpusCache = new WeakMap<CanonicalJob, JobCorpus>();

interface JobCorpus {
  titleLower: string;
  companyLower: string;
  locationLower: string;
  summaryLower: string;
  /** Combined haystack for description-level keyword scans. */
  haystack: string;
}

export function jobCorpus(job: CanonicalJob): JobCorpus {
  const cached = corpusCache.get(job);
  if (cached) return cached;
  const titleLower = (job.title ?? "").toLowerCase();
  const companyLower = (job.company ?? "").toLowerCase();
  const locationLower = (job.location ?? "").toLowerCase();
  const summaryLower = (job.summary ?? "").toLowerCase();
  const haystack = `${titleLower} ${summaryLower} ${locationLower}`;
  const corpus: JobCorpus = {
    titleLower,
    companyLower,
    locationLower,
    summaryLower,
    haystack,
  };
  corpusCache.set(job, corpus);
  return corpus;
}

/** True iff any keyword appears in the haystack (case-insensitive substring). */
export function anyKeyword(
  haystack: string,
  keywords: readonly string[],
): boolean {
  for (const k of keywords) {
    if (k && haystack.includes(k)) return true;
  }
  return false;
}

/** Returns the matched keywords (de-duplicated, in input order). */
export function matchedKeywords(
  haystack: string,
  keywords: readonly string[],
): string[] {
  const out: string[] = [];
  for (const k of keywords) {
    if (k && haystack.includes(k) && !out.includes(k)) out.push(k);
  }
  return out;
}
