# Claude Code Orchestration for Labz

This directory configures **how Claude Code develops Labz**. It is the
developer-side orchestration layer.

Two things live here:

- [`agents/`](./agents/) — specialist development agents that future
  Claude Code sessions can route to. These are *not* the same as the
  runtime agents that compose Labz itself (those live in
  [`../docs/agents/`](../docs/agents/) as specs and are currently
  implemented through backend-hosted seams per ADR-0026).
- [`commands/`](./commands/) — slash-command workflows that wrap
  common multi-step development loops (plan → implement → review →
  document).
- [`settings.json`](./settings.json) and [`hooks/`](./hooks/) —
  repo-local Claude Code prompt hooks. The current hook injects a
  soft Labz pipeline reminder on each prompt; it never blocks the
  prompt.

Codex-specific operating context lives at [`../AGENTS.md`](../AGENTS.md).
Keep Labz-specific Codex rules repo-local there rather than in global
Codex memory.

Codex-native support also lives in:

- [`../.codex/`](../.codex/) — Codex hook and specialist-agent definitions.
- [`../.agents/skills/`](../.agents/skills/) — repo-local source-command
  skill wrappers for Labz's development loop.

## Two distinct agent rosters

| Roster                                             | What it is                                                                | Where                              |
|----------------------------------------------------|----------------------------------------------------------------------------|-------------------------------------|
| **Labz runtime agents**                             | The 5 conceptual agents that compose the product (Identity, Memory, Task Execution, Monitoring, Orchestration). | [`docs/agents/`](../docs/agents/), backend-hosted seams per ADR-0026 |
| **Claude Code development agents** (this dir)      | Specialist personas Claude Code spawns to *build* Labz.                     | [`.claude/agents/`](./agents/)      |

Do not conflate them. A "frontend-engineer" Claude agent that writes
the homepage is unrelated to the "Personal Context and Memory" runtime
agent.

## Reading order for a new session

1. [`../CLAUDE.md`](../CLAUDE.md) — the operating constitution.
2. The nearest scoped `CLAUDE.md` for the area you're touching.
3. The relevant spec(s) in [`../docs/`](../docs/).
4. The relevant `.claude/agents/*.md` for the persona you're invoking.

For Codex sessions, start at [`../AGENTS.md`](../AGENTS.md), then follow
the same Labz reading order above.

## Routing principle

Default to the `principal-orchestrator` agent at the start of any
non-trivial task. It classifies the task, picks the specialist(s),
and is responsible for surfacing scope, risk, and assumptions before
work begins.
