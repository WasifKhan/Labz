# ADR-0002 — Foundation stack for the first runnable slice

- **Status:** Accepted
- **Date:** 2026-05-13
- **Owner:** Labeeb

## Context

[ADR-0001](./0001-decisions-deferred.md) intentionally deferred every
implementation choice so the durable specs in `docs/` could be written
without premature commitment. With those specs in place, Labz needs a
small, runnable foundation so future implementation slices have
something concrete to plug into.

The first runnable slice must satisfy:

- A frontend the user can load in a browser.
- A backend with a health endpoint.
- A clear seam for the integration / auth / orchestration layers,
  even if those layers are still stubs.
- A persistence placeholder we can wire memory into later.
- One-command local startup (per the `infrastructure/` "local-first,
  single-host, reversible" posture).
- No live integrations, no credentials in code, no auto-running
  workers that take external actions (root §12 still applies).

The goal is *foundation*, not feature work. This ADR fixes the
minimum set of stack decisions to make that foundation real.

## Decision

We adopt the following stack for the foundation slice. Each is
narrowly scoped to "the first runnable thing", not to "Labz's final
production stack".

1. **Backend language and runtime:** Node.js 20 LTS + TypeScript 5.
2. **Backend framework:** Fastify 4.
   - Rationale: typed, fast, minimal surface, good plugin model for
     adding the auth / approval / audit middleware described in
     [`docs/security/audit-logging.md`](../security/audit-logging.md)
     and [`docs/risk-model/approval-gates.md`](../risk-model/approval-gates.md).
3. **Frontend framework:** React 18 + Vite 5 + TypeScript 5.
   - Rationale: fastest path to a typed UI that can later host
     approval prompts, alert lists, and memory inspection.
4. **Shared contracts:** TypeScript types under `packages/contracts/`,
   consumed by both `apps/backend/` and `apps/frontend/` via a local
   path import. No publishing.
5. **Persistence placeholder:** Postgres 16, run as a container in
   `docker-compose.yml`. **No schema is committed yet.** The memory
   architecture in [`docs/memory/memory-architecture.md`](../memory/memory-architecture.md)
   will drive schema work in a separate ADR.
6. **Local runtime:** Docker Compose. One command brings up
   frontend, backend, and Postgres on the developer's machine.
7. **Env loading:** `.env` at the repo root is the single source for
   local secrets. It is git-ignored. `.env.example` documents the
   shape. Containers receive variables via Compose's `env_file:`;
   neither the frontend nor any committed code reads secrets from
   disk directly.
8. **No background workers, no schedulers, no cron, no LLM calls
   wired up** in this slice. Those land in separate ADRs once the
   identity / approval / audit core is implemented.

## Consequences

What this unblocks:

- The repository can be cloned, `./scripts/Labz` run, and a working
  health-checked app loaded in a browser.
- Future slices have concrete seams to extend: backend routes, a
  React shell, a `packages/contracts/` to keep request shapes
  honest, a Postgres instance to migrate against.

What this **does not** unblock (still requires its own ADR):

- LLM provider and routing policy.
- Persistence schema for any memory layer.
- Secrets backend (the foundation uses a local `.env`; production
  secret management is unsolved).
- Background-execution runtime / scheduler.
- Deployment target beyond the local developer machine.
- Identity beyond a single local user (Labeeb).
- Any specific third-party integration. Each requires its own ADR
  per [`docs/integrations/integration-template.md`](../integrations/integration-template.md).

Downsides accepted:

- Choosing Node/TypeScript now is mildly path-dependent for the
  runtime agents. If a later ADR moves the runtime to a different
  language, the seams remain (the backend would shrink to a thin
  HTTP layer and the runtime would live out-of-process).
- Postgres-as-placeholder may not be the right shape for every
  memory layer (episodic / vector workloads). It is a placeholder,
  explicitly — not a commitment.
- A local `.env` is the worst secrets backend that still works;
  it is acceptable only because nothing in this slice calls a
  third-party service. The instant an integration is authorized,
  the secrets-backend ADR (deferred-item #6 in ADR-0001) must
  land first.

Docs updated as part of this ADR:

- `apps/backend/README.md` — reflects the chosen stack.
- `apps/frontend/README.md` — reflects the chosen stack.
- `apps/backend/CLAUDE.md` and `apps/frontend/CLAUDE.md` — the
  "no framework chosen" hard rules now point at this ADR.
- `infrastructure/README.md` — documents the Docker Compose
  baseline.
- `docs/context/open-questions.md` — items addressed here are
  cross-linked to this ADR.
- Root `README.md` — adds a "Run it locally" section.

## Alternatives considered

- **Python + FastAPI backend.** Reasonable alternative; rejected for
  the foundation because we get a typed end-to-end story (frontend
  + backend + shared contracts) with less duplication using
  TypeScript on both sides. Python remains on the table for the
  runtime agents once an ADR opens that question.
- **Next.js fullstack.** Rejected: it conflates the apps/frontend
  and apps/backend seam this repo has been deliberately structured
  around, and makes the runtime / integration seams harder to keep
  honest.
- **No Docker, run-from-host.** Rejected: a foundation needs a
  reproducible one-command startup. Docker Compose is the lowest
  ceremony that survives a Postgres dependency.
- **SQLite instead of Postgres.** Tempting for local-first, but the
  memory architecture's eventual needs (concurrent agents writing,
  durable queues, JSONB) push toward Postgres. SQLite remains a
  fallback for offline / single-process embedded use cases if a
  future ADR justifies it.

## Open follow-ups

- ADR for the identity / permissioning / audit core (deferred-item
  #6 follow-up from ADR-0001 §"Open follow-ups").
- ADR for the secrets backend before any integration is authorized.
- ADR for the workflow / scheduler runtime before any background
  worker takes external action.
- ADR-driven schema work for each memory layer.
