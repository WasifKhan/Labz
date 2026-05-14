# Waz

Waz is a persistent personal AI operating system designed to act as Wasif's
always-on digital delegate, context engine, and task-execution layer.

Waz is **not** a chatbot. It is a multi-agent personal AI operating system with
durable memory, secure integrations, background workers, event-driven
ingestion, human-in-the-loop approval, proactive alerting, and auditable task
execution.

## Status

This repository is in **foundation mode**. The architectural, security, and
Claude-operating context that future implementation must respect is written
down in [`docs/`](./docs/). On top of that, a small runnable slice now
exists — a TypeScript Fastify backend, a React + Vite frontend, a Postgres
placeholder, and a one-command Docker Compose startup — so future work can
extend something concrete instead of starting from scratch.

No integrations are authorized, no credentials are read, no external
actions are taken. See [`CLAUDE.md`](./CLAUDE.md) §12 and
[`docs/adr/0002-foundation-stack.md`](./docs/adr/0002-foundation-stack.md).

## Where to look first

- [`CLAUDE.md`](./CLAUDE.md) — Root operating context. **Every Claude session
  working on Waz must read this first.**
- [`docs/`](./docs/) — Durable architecture, agent specifications, security
  and privacy policy, integration patterns, action-risk model, memory model,
  approval and audit workflows, ADRs, product vision, and the agentic
  development workflow.
- [`.claude/`](./.claude/) — Specialist development agents and slash-command
  workflows that future Claude Code sessions route through to build Waz.

## Repository layout

```
apps/
  frontend/         React + Vite + TS user-facing UI (foundation slice)
  backend/          Fastify + TS first-party API (foundation slice)
runtime/            agent runtime that will host the 5 runtime agents (scaffold)
integrations/       third-party connector implementations (scaffold)
packages/
  contracts/        TS contracts shared between apps/frontend + apps/backend
infrastructure/     deployment, CI/CD, secrets-backend wiring (scaffold)
tests/              cross-cutting end-to-end tests (scaffold)
config/             non-secret configuration (scaffold)
scripts/            developer utility scripts (Waz local startup)
docs/               durable operating memory (specs, ADRs, policies)
.claude/            Claude Code development agents and slash commands
```

Stack choices for the foundation slice are recorded in
[`docs/adr/0002-foundation-stack.md`](./docs/adr/0002-foundation-stack.md).
The `runtime/` and `integrations/` directories remain scaffolds — both
require their own ADRs before any code lands.

## Run it locally

Prerequisites:

- Docker Desktop (or compatible Docker engine) with Docker Compose v2.

Steps:

1. Copy `.env.example` to `.env` (the `/Waz` script does this for you the
   first time if `.env` is missing). The foundation slice does not require
   any third-party keys; populate them only when an integration ADR
   authorizes them.
2. Start the stack:

   ```sh
   ./scripts/Waz
   ```

   From a Claude Code session you can also invoke `/Waz` — it wraps the
   same script.

3. Open `http://localhost:5173` in a browser. The page shows the
   backend health, the Waz prompt (driving `POST /api/chat` when
   OpenAI is configured), the Google panel (`disconnected` until you
   complete consent), the **email composer** (ADR-0006 — Gmail
   plain-text send with per-action approval), and one fixture
   listing per job board (each with an Apply button that opens a
   review screen built from the candidate-package endpoint).

Other subcommands:

```sh
./scripts/Waz stop     # stop containers, keep the Postgres volume
./scripts/Waz reset    # stop AND drop the Postgres volume (destroys local state)
./scripts/Waz logs     # tail logs from all services
./scripts/Waz status   # docker compose ps
```

### Validation

What "the foundation slice is working" looks like:

- `curl http://localhost:4000/health` returns
  `{"status":"ok","service":"waz-backend",...}`.
- `curl http://localhost:4000/api/status` returns seven layers
  (`auth`, `integrations`, `orchestration`, `persistence`, `llm`,
  `audit`, `approvals`), each with status `stub` / `configured` /
  `not-configured` depending on what is set in `.env`.
- `curl http://localhost:4000/api/jobs/listings` returns one fixture
  listing per provider (Greenhouse, Lever, Ashby).
- `curl http://localhost:4000/api/google/status` returns
  `not-configured` (no Google client in env) or `disconnected`
  (client present, no tokens persisted) — never a 5xx.
- `http://localhost:5173/` loads, renders the Waz orb, the prompt,
  the three Google cards, and the three job-board cards.
- `docker compose ps` shows `waz-postgres`, `waz-backend`, and
  `waz-frontend` all `(healthy)`.

Backend tests run with `npm test --prefix apps/backend` (43 tests
covering `/health`, `/api/status`, `/api/integrations`, `/api/chat`
without a key, Google disconnected paths, the OAuth client + surface
clients with a mocked `fetch`, and the full job-application
prepare → approval → deferred-submit flow). No live network calls
are made by any test.

### Live Gmail send (ADR-0006)

The send surface is authorized but requires fresh OAuth consent
that includes the `gmail.send` scope. If you previously consented
under ADR-0004 only, click **Disconnect** in the Google panel and
re-run **Connect Google** — the new consent screen will request
`gmail.send` in addition to the readonly scopes. Once connected:

1. Type a recipient (autocomplete is populated from your recent
   inbox senders), subject, and message.
2. Click **Prepare to send**. The backend validates the body, opens
   an approval, and returns the draft.
3. Click **Approve and send**. The backend grants the approval
   server-side, calls Gmail `users.messages.send`, and reports
   success with the Gmail message id. The body is never written to
   the audit log; only its length, recipient address, and subject
   line are recorded.

### What this slice is NOT

- Not a production deploy. `infrastructure/` still has no deploy
  target. The foundation stack is local-first.
- Not an authorization of any integration. Even when keys are
  present in `.env`, no code reads or acts on them. Every
  integration requires its own ADR per
  [`docs/integrations/integration-template.md`](./docs/integrations/integration-template.md).
- Not a memory schema. `docs/memory/memory-architecture.md` is the
  spec; the Postgres placeholder ships without a committed schema.

## Guiding principle

> Waz should know enough about Wasif's life to be genuinely useful, but every
> sensitive action must be permissioned, auditable, reversible where
> possible, and aligned with Wasif's explicit intent.
