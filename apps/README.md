# apps/

User-facing applications. Both apps now have a runnable foundation
slice — see [`../docs/adr/0002-foundation-stack.md`](../docs/adr/0002-foundation-stack.md).

## Layout

- [`frontend/`](./frontend/) — React 18 + Vite 5 + TypeScript. Renders
  the backend health and subsystem-layer status. Will host approval
  prompts, alerts, briefings, memory inspection, and audit views as
  those land.
- [`backend/`](./backend/) — Fastify 4 + TypeScript. Serves
  `frontend/` over typed contracts from
  [`../packages/contracts/`](../packages/contracts/) and hosts the
  current provider, permissioning, audit, approval, memory, and
  scheduler seams.

## What does NOT live here

- Future separate runtime-process code → [`../runtime/`](../runtime/),
  only after an ADR supersedes ADR-0026.
- Connector specs → [`../docs/integrations/`](../docs/integrations/);
  current connector code lives under [`backend/src/providers/`](./backend/src/providers/).
- Shared contracts / types → [`../packages/contracts/`](../packages/contracts/).
- Deployment / CI → [`../infrastructure/`](../infrastructure/).

## Running

From the repo root: `./scripts/Labz` (or `/Labz` inside a Claude Code
session). See the root [`README.md`](../README.md) §"Run it locally".
