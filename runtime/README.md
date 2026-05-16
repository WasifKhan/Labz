# runtime/

The agent runtime that will eventually host Waz's **5 conceptual agents**.
**Empty.** Specs exist; no code yet.

## Where the code actually lives today

The responsibilities this directory would own are currently implemented in
`apps/backend/src/`:

| Responsibility (`docs/agents/`)         | Lives today in                                       |
|------------------------------------------|------------------------------------------------------|
| Identity / Permissioning / Security      | `apps/backend/src/services/permissions.ts`, `apps/backend/src/services/auth/`, `apps/backend/src/middleware/security.ts`, `apps/backend/src/services/approvals.ts`, `apps/backend/src/services/audit.ts` |
| Personal Context / Memory                | `apps/backend/src/services/memory/` (conversation, durable records, Drive truth sync, Gmail sync, rollup, summarizer, scheduler, context bootstrap) and `apps/backend/src/services/personal-context.ts` |
| Task Execution                           | `apps/backend/src/services/jobs/` (apply runner, browser driver, validators, etc.), `apps/backend/src/services/google-mutations.ts`, `apps/backend/src/services/gmail-send.ts` |
| Monitoring / Alerting / Escalation       | Not implemented yet (read-only home page surfaces today; no proactive alerts) |
| Orchestration                            | `apps/backend/src/services/orchestration.ts` (small foundation), `apps/backend/src/services/memory/scheduler.ts` (ADR-0024 in-process scheduler) |
| Integration gateway                      | `apps/backend/src/providers/` (Google, OpenAI, jobs, banking, phone, health, social) |
| Audit-log writer                         | `apps/backend/src/services/audit.ts` (in-memory; ADR-0028 will replace with durable) |
| Workflow / scheduler runtime             | `apps/backend/src/services/memory/scheduler.ts` (memory tasks only — ADR-0024) |
| Memory-layer abstractions                | `apps/backend/src/services/memory/store.ts`, `apps/backend/src/db/schema.ts` |

This is documented honestly because future contributors (and Claude sessions)
will be told by scoped CLAUDE.md to write to `runtime/` and find it empty.
The current arrangement is the legitimate home for these seams until an
ADR moves them.

## Not to be confused with

[`../.claude/agents/`](../.claude/agents/) — those are Claude Code
**development** personas that build Waz. Unrelated to the runtime
agents this directory would eventually host.

## Status

- No language, scheduler, persistence layer, or workflow
  representation chosen for a runtime-as-its-own-process split.
- The open scaffold-disposition question (whether to retire this
  directory, or commit to a future migration) is tracked alongside
  the rest of the open questions in
  [`../docs/context/open-questions.md`](../docs/context/open-questions.md).
- See [`../docs/adr/0001-decisions-deferred.md`](../docs/adr/0001-decisions-deferred.md).

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
