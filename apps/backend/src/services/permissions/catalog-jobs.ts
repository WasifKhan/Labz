import type { ActionDescriptor } from "./_types.js";

export const JOBS_CATALOG: Record<string, ActionDescriptor> = {
  // Job-boards read-only foundation surfaces (ADR-0005, fixture-first).
  "jobs.providers.status": {
    actionClass: "jobs.providers.status",
    riskClass: "low",
    reversibility: "reversible",
    description: "Describe per-provider job-board readiness (fixture vs live).",
    requiresFreshApproval: false,
  },
  "jobs.listings.read": {
    actionClass: "jobs.listings.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read public job listings via a registered job-board provider " +
      "(Greenhouse / Lever / Ashby). Fixture-first; live mode only hits " +
      "publicly-documented job-board APIs intended for embedding.",
    requiresFreshApproval: false,
  },
  "jobs.detail.read": {
    actionClass: "jobs.detail.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read a single public job posting's detail payload.",
    requiresFreshApproval: false,
  },
  "jobs.application.prepare": {
    actionClass: "jobs.application.prepare",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a local-only application package for a job (no third-party calls). " +
      "Subsequent submission is gated by a fresh approval and never executes " +
      "a real third-party POST in this slice.",
    requiresFreshApproval: false,
  },
  "jobs.candidate.assemble": {
    actionClass: "jobs.candidate.assemble",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Assemble a candidate package for review: resolve job detail, pull " +
      "the configured Wasif profile, and best-effort detect resume files " +
      "via the read-only Drive metadata scope. No third-party writes.",
    requiresFreshApproval: false,
  },
  // jobs.application.submit / .apply — low-risk per ADR-0010.
  //
  // The substantive safety guarantee for the apply flow is the §12
  // code-level deferral of the real third-party POST (still in force),
  // not the approval gate. The approval gate's role here was friction-
  // for-friction's-sake; ADR-0010 removes it. When a future ADR
  // authorizes a real POST against a specific provider+account
  // pairing, the new per-provider action class MUST be registered as
  // high-risk + fresh-approval (that ADR will say so explicitly).
  "jobs.application.submit": {
    actionClass: "jobs.application.submit",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Stage a prepared application against a third-party job board. " +
      "Records a 'submission-deferred' row instead of issuing a real " +
      "POST (root CLAUDE.md §12 still blocks wire traffic). Low-risk " +
      "per ADR-0010 — no fresh approval is required for the staging step.",
    requiresFreshApproval: false,
  },
  "jobs.discovery.refresh": {
    actionClass: "jobs.discovery.refresh",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Re-pull listings from every registered job-board provider, " +
      "normalize, deduplicate cross-board duplicates, and persist canonical " +
      "rows. Read-only against providers (ADR-0005); write-only into the " +
      "local SQLite store.",
    requiresFreshApproval: false,
  },
  "jobs.available.read": {
    actionClass: "jobs.available.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Return canonical job rows that have not yet been applied to. " +
      "Filters out any canonical job with a non-terminal application record, " +
      "standing dismissal, stale posting date, incompatible geography, low " +
      "compensation, or poor relevance. Display eligibility is separate from " +
      "application pacing; no company-level display cap is applied.",
    requiresFreshApproval: false,
  },
  "jobs.relevance.llm.score": {
    actionClass: "jobs.relevance.llm.score",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Optional ADR-0037 LLM rerank of already-discovered public job metadata " +
      "against Wasif's structured job-search profile. No provider writes, no " +
      "raw resume text, and deterministic heuristic ranking remains the fallback.",
    requiresFreshApproval: false,
  },
  "jobs.application.apply": {
    actionClass: "jobs.application.apply",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "One-click apply against a canonical job. Atomically claims the " +
      "DB-unique application row, drives prepare + submit through the " +
      "configured execution path, and persists the durable outcome. " +
      "Live provider POSTs and browser submits are gated by " +
      "JOB_BOARDS_LIVE and ADR-0017/0018. Low-risk per ADR-0010 — no " +
      "fresh approval needed.",
    requiresFreshApproval: false,
  },
  "jobs.application.records.read": {
    actionClass: "jobs.application.records.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read durable application-attempt records.",
    requiresFreshApproval: false,
  },
  // Dismissals (ADR-0013). Both low-risk: dismissal is a local
  // "not interested" marker that never reaches a provider; restore is
  // an in-process delete of that marker.
  "jobs.application.dismiss": {
    actionClass: "jobs.application.dismiss",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Mark a canonical job as 'not interested' and hide it from the " +
      "active feed. Local-only marker; never touches a provider. " +
      "Reversible via jobs.application.restore.",
    requiresFreshApproval: false,
  },
  "jobs.application.restore": {
    actionClass: "jobs.application.restore",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Remove a 'not interested' marker. The canonical job becomes " +
      "eligible to reappear in the active feed when next discovered, " +
      "unless an application record already excludes it.",
    requiresFreshApproval: false,
  },
  "jobs.application.dismissed.read": {
    actionClass: "jobs.application.dismissed.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read durable 'not interested' markers.",
    requiresFreshApproval: false,
  },
  // Standing dismiss rules (ADR-0014). All low-risk: a rule is a
  // local read-time filter that never reaches a provider; the
  // canonical store and provider listings remain unchanged.
  "jobs.standing_rule.create": {
    actionClass: "jobs.standing_rule.create",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Create a standing 'block all from <company>' rule so future " +
      "matches never appear in the active feed. Read-time filter " +
      "only; nothing reaches a provider. Reversible via " +
      "jobs.standing_rule.delete.",
    requiresFreshApproval: false,
  },
  "jobs.standing_rule.delete": {
    actionClass: "jobs.standing_rule.delete",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Remove a standing dismiss rule. Matching canonical rows " +
      "become eligible to reappear in the active feed on the next " +
      "discovery pass.",
    requiresFreshApproval: false,
  },
  "jobs.standing_rule.read": {
    actionClass: "jobs.standing_rule.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the current set of standing dismiss rules.",
    requiresFreshApproval: false,
  },
};
