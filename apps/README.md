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
  [`../packages/contracts/`](../packages/contracts/) and bridges into
  the runtime once the runtime exists.

## What does NOT live here

- The agent runtime → [`../runtime/`](../runtime/).
- Connectors to third-party services → [`../integrations/`](../integrations/).
- Shared contracts / types → [`../packages/contracts/`](../packages/contracts/).
- Deployment / CI → [`../infrastructure/`](../infrastructure/).

## Running

From the repo root: `./scripts/Waz` (or `/Waz` inside a Claude Code
session). See the root [`README.md`](../README.md) §"Run it locally".
