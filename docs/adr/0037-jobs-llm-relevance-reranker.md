# ADR-0037 — Jobs LLM relevance reranker

- **Status:** Accepted
- **Date:** 2026-05-17
- **Owner:** product-architect / backend-engineer

## Context

ADR-0016 deliberately rejected LLM-driven job ranking because it would
add a new backend LLM consumer. Wasif has now explicitly authorized
that extra LLM call for the job panel when it improves result quality.

The deterministic job ranker remains useful for freshness,
geography, compensation, blocked-company, and seniority hard gates.
Those gates are testable and should not be weakened. The weak point is
description-level relevance among jobs that survive those gates:
generic titles can hide excellent AI/ML/recommendation systems roles,
and plausible titles can still be shallow or adjacent.

## Decision

Authorize `JobsService` to use the existing `LlmProvider` seam for an
optional structured-JSON job relevance rerank under action class
`jobs.relevance.llm.score`.

The reranker:

- runs only after source discovery, deduplication, applied/dismissed
  suppression, standing rules, last-30-days freshness filtering, and
  hard eligibility checks;
- sends bounded public job metadata plus the structured Wasif
  job-search profile summary, not raw resume documents;
- asks for JSON decisions containing relevance score, seniority,
  geography, compensation, skill, leadership, inclusion reason, and
  exclusion reason;
- never rescues hard ranking rejects for incompatible geography or
  clearly low compensation;
- falls back to deterministic heuristic ranking when the LLM provider
  is unconfigured, malformed, slow, or errors;
- emits metadata-only audit entries. Audit records counts, model id
  when available, status, and failure reason; it does not store raw
  prompts, job descriptions, or model responses.

## Consequences

The job board can use richer description-level judgment without
making source retrieval or hard filters opaque. Latency and token cost
increase when `OPENAI_API_KEY` is configured, so the reranker is
bounded to a limited candidate set per `/api/jobs/available` read.

Docs updated with this ADR:

- `apps/backend/CLAUDE.md` lists `JobsService` as an authorized
  `LlmProvider` consumer.
- `apps/backend/src/services/README.md` lists ADR-0037 on the jobs
  service row.
- `docs/integrations/job-boards.md` describes the optional LLM rerank
  and fallback behavior.

## Alternatives considered

- **Replace the heuristic ranker with an LLM.** Rejected. The
  hard gates are safety and quality controls, not subjective ranking
  hints.
- **Run one LLM call per job.** Rejected for latency and cost. A
  bounded batch rerank is sufficient for the visible board.
- **Store a generated profile in the database.** Deferred. The
  profile file already carries source evidence and can be updated
  safely by future agents.

## Open follow-ups

- Add a preference-backed profile editor if Wasif wants to tune
  target roles or compensation without code changes.
- Consider a separate live-search provider ADR if Remotive inventory
  remains too sparse.
