# runtime/

The agent runtime that implements Waz's **5 conceptual agents**.
**Empty.** Specs exist; no implementation yet.

## What it will host

Implementations of the agents specified in
[`../docs/agents/`](../docs/agents/):

1. Identity, Permissioning, and Security.
2. Personal Context and Memory.
3. Task Execution.
4. Monitoring, Alerting, and Escalation.
5. Orchestration.

Plus the supporting machinery they share:

- The integration gateway (the only path to third-party services).
- The approval pipeline.
- The audit-log writer.
- The workflow / scheduler runtime.
- The memory layer abstractions.

## Not to be confused with

[`../.claude/agents/`](../.claude/agents/) — those are Claude Code
**development** personas that build Waz. They are unrelated to the
runtime agents this directory will host.

## Status

- No language, scheduler, persistence layer, or workflow
  representation chosen.
- See [`../docs/adr/0001-decisions-deferred.md`](../docs/adr/0001-decisions-deferred.md).

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
