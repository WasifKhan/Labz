# Infrastructure — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../CLAUDE.md). Read it first.
Owned by [`devops-infra-engineer`](../.claude/agents/devops-infra-engineer.md).

## Purpose

Deployment, CI/CD, container/runtime configuration, secrets-backend
wiring, and the background-worker runtime.

## Hard rules

1. **No infra introduced without an ADR.** Premature infra is
   harder to remove than to add.
2. **No secrets in this directory.** Not in env files, not in IaC,
   not in CI variables that get printed. Secrets live in the chosen
   secrets backend and are fetched at use.
3. **CI fails loudly on:** committed secret patterns, unattributed
   test fixtures, missing audit assertions on new external-action
   paths.
4. **Background workers honor the approval gate and audit log.**
   No "internal cron" exception. Auto-running workers that take
   external actions remain blocked until `CLAUDE.md` §12 is
   explicitly lifted for those actions.
5. **Rotation and revocation are exercised in CI**, not assumed.
6. **Deploy must be reversible.** Or its irreversibility is
   documented and Labeeb-acknowledged before shipping.

## Allowed responsibilities

- IaC, container definitions, deployment configs.
- CI workflows.
- Secrets-backend interface to the runtime's Identity agent.
- Monitoring and alerting for the deploy surface itself (distinct
  from product alerting, which Agent 4 owns).

## Out of scope here

- Application code → `apps/`, `runtime/`, `integrations/`.
- Runtime business logic → `runtime/`.
- Product-level alerting → `runtime/` (Agent 4).

## Common mistakes to avoid

- Encoding a "dev" token in a CI variable as a "temporary"
  shortcut.
- Adding a deploy path that skips the CI gate set ("just this
  once").
- Standing up a managed service before an ADR justifies the
  recurring cost and lock-in.
- A monitoring dashboard that surfaces personal data without going
  through the same data-class controls as the runtime.

## Validation expectations

- Secrets scan green.
- Rotation path exercised in CI.
- Revocation path exercised in CI.
- A real deploy to a real environment, with a real rollback drill,
  before claiming the deploy works.
