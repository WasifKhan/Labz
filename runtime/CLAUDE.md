# Runtime — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../CLAUDE.md). Read it first.
Owned by [`agent-runtime-engineer`](../.claude/agents/agent-runtime-engineer.md).

## Purpose

Doc-only forwarding pointer for the 5 conceptual runtime agents and
the shared machinery they need. Per ADR-0026, the current
implementation lives in `apps/backend/src/`; do not add code here
unless a successor ADR explicitly revives a separate runtime process.

## Hard rules

1. **Specs are the contract.** Runtime responsibilities are specified
   in [`../docs/agents/`](../docs/agents/) and currently implemented
   under [`../apps/backend/src/`](../apps/backend/src/).
2. **The Identity / Permissioning agent is the only path outward.**
   No other code in this directory may call a third-party API
   directly.
3. **The Personal Context and Memory agent is the only writer to
   durable memory.** Other agents propose updates and receive
   filtered read views.
4. **The Task Execution agent is the only side-effect surface
   outside Labz.** Drafts vs. sends, idempotency, reversibility
   metadata — all live here.
5. **Risk classification happens before execution.** Unclassified
   actions do not run. Standing approvals never cover high-risk.
6. **Audit-log unavailability blocks dependent actions.** It does
   not allow them through.
7. **Workflows are resumable.** Process restarts don't lose state.
   In-flight state is durable.

## Allowed responsibilities

- README / operating-context pointers that keep future implementers
  routed to the backend-hosted seams.
- Future runtime-process code only after an accepted ADR supersedes
  ADR-0026.

## Out of scope here

- Current HTTP / RPC routing, provider seams, permissioning, audit,
  approvals, memory, and scheduler code → [`../apps/backend/`](../apps/backend/).
- UI rendering → [`../apps/frontend/`](../apps/frontend/).
- Connector specs → [`../docs/integrations/`](../docs/integrations/).
- Deployment, scheduling infra, secrets backend wiring →
  [`../infrastructure/`](../infrastructure/).

## Common mistakes to avoid

- Adding a "fast path" that lets one agent call a third-party API
  directly because the gateway "would be slower".
- Caching an approval decision so the next similar action doesn't
  prompt — explicitly forbidden by
  [`../docs/risk-model/approval-gates.md`](../docs/risk-model/approval-gates.md) §7.
- Letting an LLM-generated plan re-classify an action's risk.
- "Best-effort" audit writes that proceed without acknowledgment.
- Storing Sensitive-class memory anywhere outside its dedicated
  layer.

## Validation expectations

- Spec-conformance suite per agent.
- Approval-gate tests on every action class.
- Audit-log production tests on every external-action path and every
  Sensitive-memory write.
- Workflow resumption tests across simulated process restarts.
- Revocation-propagation tests for any source-derived memory.
