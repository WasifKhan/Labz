# Waz

Waz is a persistent personal AI operating system designed to act as Wasif's
always-on digital delegate, context engine, and task-execution layer.

Waz is **not** a chatbot. It is a multi-agent personal AI operating system with
durable memory, secure integrations, background workers, event-driven
ingestion, human-in-the-loop approval, proactive alerting, and auditable task
execution.

## Status

This repository hosts a working single-user deployment. The architectural,
security, and Claude-operating context every change must respect lives under
[`docs/`](./docs/) and in scoped `CLAUDE.md` files. Twenty-five accepted ADRs
([`docs/adr/`](./docs/adr/)) cover the authorized surfaces today, including:

- Google (Gmail/Calendar/Drive/Docs/Contacts) — read access (ADR-0004) and
  the per-action, approval-gated mutation surfaces (ADR-0009), plus authorized
  Gmail send (ADR-0006), LLM-backed reply drafting (ADR-0011), and Drive content
  preview (ADR-0012).
- Job boards (Greenhouse, Lever, Ashby) — fixture-first listings with optional
  live read mode, the one-click apply flow (ADR-0010), real wire submission
  (ADR-0017), browser-driven apply (ADR-0018), and the gated CAPTCHA solver
  (ADR-0019).
- Persistent multi-layer memory (ADR-0021), semantic retrieval (ADR-0023),
  scheduled memory tasks (ADR-0024).
- Banking via Plaid (ADR-0008, read-only), phone/health/social context surfaces,
  the OpenAI-TTS voice agent (ADR-0020), public weather (ADR-0025), and
  publicly-hosted single-user sign-in (ADR-0022).

Every external action runs through the risk model in
[`docs/risk-model/`](./docs/risk-model/) and the approval pipeline; every action
and sensitive memory write produces an audit entry. The `runtime/` and
`integrations/` directories remain conceptual scaffolds — the integration
seams currently live under `apps/backend/src/providers/` (see each scoped
README).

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
  frontend/         React + Vite + TS user-facing UI
  backend/          Fastify + TS first-party API, integration seams,
                    services, durable SQLite store, audit + approvals
runtime/            scaffold — agent runtime spec (no code yet)
integrations/       scaffold — third-party connector home (code lives
                    under apps/backend/src/providers/ today)
packages/
  contracts/        TS contracts shared between apps/frontend + apps/backend
infrastructure/     deployment, CI/CD, secrets-backend wiring (scaffold)
tests/              cross-cutting end-to-end tests (scaffold)
config/             non-secret configuration (scaffold)
scripts/            developer utility scripts (Waz local startup)
docs/               durable operating memory (specs, ADRs, policies)
.claude/            Claude Code development agents and slash commands
```

Stack choices are recorded in
[`docs/adr/0002-foundation-stack.md`](./docs/adr/0002-foundation-stack.md).

## Run it locally

Prerequisites:

- Docker Desktop (or compatible Docker engine) with Docker Compose v2.

Steps:

1. Copy `.env.example` to `.env` (the `/Waz` script does this for you the
   first time if `.env` is missing). Integration credentials are only read
   when their owning ADR has authorized that surface.
2. Start the stack:

   ```sh
   ./scripts/Waz
   ```

   From a Claude Code session you can also invoke `/Waz` — it wraps the
   same script.

3. Open `http://localhost:5173` in a browser. The home page is the
   personal command center described in [`docs/product/home-layout.md`](./docs/product/home-layout.md):
   a horizontal three-column layout with a persistent Waz header and Focus
   Panel in the middle, Google + Finance rails on the left, and Jobs +
   Approvals + Phone + Social rails on the right.

Other subcommands:

```sh
./scripts/Waz stop     # stop containers, keep the Postgres volume
./scripts/Waz reset    # stop AND drop the Postgres volume (destroys local state)
./scripts/Waz logs     # tail logs from all services
./scripts/Waz status   # docker compose ps
```

### Validation

- `npm test --prefix apps/backend` — full backend test suite (502 tests at
  time of writing). No live network calls are made.
- `npm test --prefix apps/frontend` — Vitest + jsdom (236 tests at time of
  writing).
- `npm run typecheck --prefix apps/backend` and `--prefix apps/frontend` —
  TypeScript strict mode.
- `curl http://localhost:4000/health` returns
  `{"status":"ok","service":"waz-backend",...}`.
- `curl http://localhost:4000/api/status` returns seven layers
  (`auth`, `integrations`, `orchestration`, `persistence`, `llm`,
  `audit`, `approvals`, `personal`), each with a status reflecting current
  env wiring.
- `docker compose ps` shows `waz-postgres`, `waz-backend`, and
  `waz-frontend` all `(healthy)`.

### Live Gmail send (ADR-0006)

The send surface is authorized but requires fresh OAuth consent that
includes the `gmail.send` scope. If you previously consented under
ADR-0004 only, click **Disconnect** in the Google panel and re-run
**Connect Google** — the new consent screen will request `gmail.send`
in addition to the readonly scopes. The send flow follows the
prepare → approve → execute pipeline used by every Google mutation
surface under ADR-0009; the body is never written to the audit log.

### Production deployment (ADR-0022)

Hosted Waz is single-user. Frontend on Vercel, backend on a persistent
host, Google OAuth sign-in allowlisted to `WAZ_ALLOWED_EMAIL`. The
backend refuses to start with an unsafe auth configuration. See
[`docs/deployment/`](./docs/deployment/) for the deploy guide,
environment variables, Google OAuth setup, and domain checklist.

## Guiding principle

> Waz should know enough about Wasif's life to be genuinely useful, but every
> sensitive action must be permissioned, auditable, reversible where
> possible, and aligned with Wasif's explicit intent.
