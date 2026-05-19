# infrastructure/

Deployment, CI/CD, container definitions, background-worker runtime
configuration, secrets-backend wiring.

## Status

For the **foundation slice** ([`../docs/adr/0002-foundation-stack.md`](../docs/adr/0002-foundation-stack.md)):

- Local-first runtime is in place via Docker Compose:
  - [`../docker-compose.yml`](../docker-compose.yml)
  - [`../apps/backend/Dockerfile`](../apps/backend/Dockerfile)
  - [`../apps/frontend/Dockerfile`](../apps/frontend/Dockerfile)
  - [`../scripts/Labz`](../scripts/Labz) (one-command startup)
- One container per app, plus a Postgres placeholder reachable only
  on the Compose network (no host port published).
- Healthchecks on every service.

Still **not chosen** (each requires its own ADR):

- Cloud provider or remote-deploy target.
- Background-worker runtime / scheduler.
- Secrets backend (the foundation reads `.env` locally; nothing
  in committed code calls a third party).
- CI pipeline.

## Default posture

Until an ADR authorizes otherwise:

- **Local-first.**
- **Single-host.**
- **Reversible.**

## Eventual responsibilities

- Containerization, deployment, environment configuration.
- CI pipeline (lint, type-check, tests, secrets-scan, audit-coverage
  check on every change).
- Secrets-backend wiring (the runtime's Identity agent is the only
  consumer).
- Background-worker runtime, with the same approval-gate and
  audit-log obligations as foreground code.

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
