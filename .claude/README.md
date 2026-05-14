# Claude Code Orchestration for Waz

This directory configures **how Claude Code develops Waz**. It is the
developer-side orchestration layer.

Two things live here:

- [`agents/`](./agents/) — specialist development agents that future
  Claude Code sessions can route to. These are *not* the same as the
  runtime agents that compose Waz itself (those live in
  [`../docs/agents/`](../docs/agents/) as specs and will be implemented
  under [`../runtime/`](../runtime/)).
- [`commands/`](./commands/) — slash-command workflows that wrap
  common multi-step development loops (plan → implement → review →
  document).

## Two distinct agent rosters

| Roster                                             | What it is                                                                | Where                              |
|----------------------------------------------------|----------------------------------------------------------------------------|-------------------------------------|
| **Waz runtime agents**                             | The 5 conceptual agents that compose the product (Identity, Memory, Task Execution, Monitoring, Orchestration). | [`docs/agents/`](../docs/agents/), [`runtime/`](../runtime/) |
| **Claude Code development agents** (this dir)      | Specialist personas Claude Code spawns to *build* Waz.                     | [`.claude/agents/`](./agents/)      |

Do not conflate them. A "frontend-engineer" Claude agent that writes
the homepage is unrelated to the "Personal Context and Memory" runtime
agent.

## Reading order for a new session

1. [`../CLAUDE.md`](../CLAUDE.md) — the operating constitution.
2. The nearest scoped `CLAUDE.md` for the area you're touching.
3. The relevant spec(s) in [`../docs/`](../docs/).
4. The relevant `.claude/agents/*.md` for the persona you're invoking.

## Routing principle

Default to the `principal-orchestrator` agent at the start of any
non-trivial task. It classifies the task, picks the specialist(s),
and is responsible for surfacing scope, risk, and assumptions before
work begins.
