# Labz — Agent Roster

The five conceptual agents that compose Labz. Each has a full spec in
[`../agents/`](../agents/); this file is the at-a-glance summary.

| # | Agent                                   | One-line role                                                                | Spec |
|---|-----------------------------------------|------------------------------------------------------------------------------|------|
| 1 | Identity, Permissioning, and Security   | Trust root: auth, scopes, credentials, approvals, audit.                     | [spec](../agents/identity-permissioning-security.md) |
| 2 | Personal Context and Memory             | Build and maintain the structured, attributed model of Labeeb's life.         | [spec](../agents/personal-context-memory.md) |
| 3 | Task Execution                          | Carry out concrete actions on Labeeb's behalf, risk-classified and gated.     | [spec](../agents/task-execution.md) |
| 4 | Monitoring, Alerting, and Escalation    | Decide when Labeeb should be told, batched, briefed, or left alone.           | [spec](../agents/monitoring-alerting-escalation.md) |
| 5 | Orchestration                           | Plan, route, sequence, retry, and trace multi-step workflows across agents.  | [spec](../agents/orchestration.md) |

## Interaction rules

- The **Orchestration Agent** is the only agent allowed to compose
  multi-step workflows. Other agents must not "secretly orchestrate"
  by chaining tool calls past their own scope.
- **Identity, Permissioning, and Security** is consulted by every agent
  before reading authorized data or emitting an external action. There
  is no out-of-band path.
- **Personal Context and Memory** is the only agent allowed to write
  durable memory. Other agents propose updates and receive read views.
- **Task Execution** is the only agent that performs side effects
  outside Labz.
- **Monitoring, Alerting, and Escalation** has read access broadly but
  no write access to external systems; notifications are themselves
  classified actions and gated by the same rules.
