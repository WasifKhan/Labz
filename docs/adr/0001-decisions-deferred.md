# ADR-0001 — Decisions deferred at repository initialization

- **Status:** Accepted
- **Date:** 2026-05-13
- **Owner:** Labeeb

## Context

Labz is being initialized as a Claude-ready repository for a
multi-agent personal AI operating system. The product concept,
agentic architecture, security/permissioning rules, memory model,
risk model, and approval workflow have been written down as durable
operating context. **Implementation has not started.**

To prevent invention and premature commitment, this ADR records the
choices that were *intentionally not made* at initialization.

## Decision

The following are explicitly **deferred** and must each be the
subject of a separate, focused ADR before code that depends on them
is written:

1. Implementation language(s) and runtime(s).
2. Persistence layer(s) for each memory layer (relational, document,
   graph, vector, or a mix).
3. Deployment target (local-first, cloud, hybrid).
4. Notification / approval surface (mobile push, dedicated app,
   email, terminal, mixed).
5. Identity model beyond single-user (Labeeb). Multi-device is a
   separate question.
6. Secrets backend.
7. Background-execution runtime and scheduler.
8. LLM provider(s), model selection policy, and routing.
9. Local vs. cloud inference for Sensitive-class data.
10. Workflow representation (state machine, DAG, code-as-config).
11. Audit-log storage tier and tamper-evidence mechanism.
12. Per-class data retention windows.

No integration is authorized at initialization. Each integration
requires its own ADR before becoming `Authorized` (see
[`../integrations/integration-template.md`](../integrations/integration-template.md)).

## Consequences

- The codebase is intentionally language- and stack-agnostic until
  ADRs fix specific items above.
- Specs in `docs/agents/`, `docs/security/`, `docs/memory/`,
  `docs/risk-model/`, `docs/workflows/`, and `docs/integrations/`
  describe **contracts and policies**, not implementations.
- Any PR that introduces a deferred decision implicitly must
  reference (or open) the relevant ADR.

## Alternatives considered

- **Pick everything up-front.** Rejected: premature commitment to a
  stack would either constrain Labeeb's later choices or be quietly
  ignored once real implementation began.
- **Leave the deferrals undocumented.** Rejected: future Claude
  sessions need an explicit list of "do not invent" items, not
  silence.

## Open follow-ups

- Open the first concrete ADR when the first implementation slice
  is chosen. The recommended first slice is the **Identity /
  Permissioning / Security Agent's authorization-and-audit core**,
  with no integrations attached — because every other agent
  depends on it.

## Subsequent ADRs

- [ADR-0002](./0002-foundation-stack.md) — fixed the language,
  framework, persistence placeholder, and local runtime needed to
  make the first runnable slice exist. Items #1, #3, and (partially)
  #2 of the deferred list above are addressed for the foundation
  slice; the remaining items remain deferred.
