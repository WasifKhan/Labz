# Claude Code Agent Roster

At-a-glance reference for the development-side specialists. Full
agent files live in [`../../.claude/agents/`](../../.claude/agents/).

| Agent                                                                                          | Owns                                                                                       | Required for                                              |
|------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------|------------------------------------------------------------|
| [`principal-orchestrator`](../../.claude/agents/principal-orchestrator.md)                     | Routing, scoping, risk-read, sequencing.                                                    | Default first agent on any non-trivial task.               |
| [`product-architect`](../../.claude/agents/product-architect.md)                               | Specs, ADRs, contracts.                                                                      | Any change implying a new decision.                        |
| [`frontend-engineer`](../../.claude/agents/frontend-engineer.md)                               | [`apps/frontend/`](../../apps/frontend/).                                                   | UI code changes.                                            |
| [`backend-engineer`](../../.claude/agents/backend-engineer.md)                                 | [`apps/backend/`](../../apps/backend/).                                                     | Backend API changes.                                        |
| [`agent-runtime-engineer`](../../.claude/agents/agent-runtime-engineer.md)                     | [`runtime/`](../../runtime/) — the 5 runtime agents and shared machinery.                   | Runtime / agent-engine work.                                |
| [`integration-engineer`](../../.claude/agents/integration-engineer.md)                         | [`apps/backend/src/providers/`](../../apps/backend/src/providers/) — third-party provider seams. | Connector implementation, gated by spec + `Authorized` ADR. |
| [`security-privacy-engineer`](../../.claude/agents/security-privacy-engineer.md)               | Authorization, secrets, audit, retention, risk model, threat model.                         | Any diff touching those areas. Mandatory reviewer.           |
| [`designer-ux-engineer`](../../.claude/agents/designer-ux-engineer.md)                         | UX decisions for approvals, briefings, alerts, inspection, attention discipline.            | UX-level decisions, before UI implementation.                |
| [`qa-test-engineer`](../../.claude/agents/qa-test-engineer.md)                                 | Tests, including safety-critical category coverage.                                          | Every change. Runs `/validate`.                              |
| [`devops-infra-engineer`](../../.claude/agents/devops-infra-engineer.md)                       | [`infrastructure/`](../../infrastructure/) — deployment, CI/CD, secrets backend wiring.      | Infra changes. Gated by ADR.                                 |
| [`docs-memory-maintainer`](../../.claude/agents/docs-memory-maintainer.md)                     | [`docs/`](../) and nested `CLAUDE.md` coherence.                                            | After any change shifting a contract or convention.          |
| [`code-reviewer`](../../.claude/agents/code-reviewer.md)                                       | Multi-axis review.                                                                           | Every change. Runs `/review`. Last gate before "done".       |

## Routing principles

- **Default to `principal-orchestrator` first.** It picks the rest.
- **One specialist per directory.** Cross-directory edits trigger a
  re-route.
- **Security review is additive, not alternative.** A backend change
  that touches audit gets `code-reviewer` *and*
  `security-privacy-engineer`.
- **Specs before code.** `product-architect` runs before the
  specialist that implements the change.

## Anti-patterns

- A specialist writing in another specialist's directory because
  "it's faster".
- Skipping the orchestrator on a "small" task that turns out to
  touch security or scope.
- Treating `code-reviewer` as optional.
- Declaring done before `/validate` and `/review` have run.
