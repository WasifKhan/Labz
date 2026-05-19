# Agentic Development Workflow

How Claude Code develops Labz. This directory documents the
**developer-side** orchestration: the specialist agents in
[`../../.claude/agents/`](../../.claude/agents/), the slash
commands in [`../../.claude/commands/`](../../.claude/commands/),
and the loop they implement together.

Distinct from [`../agents/`](../agents/), which specifies the
**runtime** agents that compose Labz itself.

## Contents

- [`development-workflow.md`](./development-workflow.md) — The
  understand → route → plan → implement → validate → review →
  document loop and what each step owns.
- [`claude-agent-roster.md`](./claude-agent-roster.md) — At-a-
  glance roster of the development-side specialist agents.
- [`command-reference.md`](./command-reference.md) — At-a-glance
  reference for the `.claude/commands/` workflow.

## When to read this

- At the start of any session that's going to involve more than a
  trivial edit.
- When deciding which `.claude/agents/<name>.md` to invoke.
- When a previous session's behavior is unclear.
