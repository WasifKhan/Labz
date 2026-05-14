---
description: Start the local Dockerized Waz app (frontend + backend + Postgres) and print the URL.
---

# /Waz

One-command startup for the local Waz foundation slice. Brings up the
frontend, backend, and Postgres placeholder via Docker Compose and
prints the URL.

## What it does

1. Verify the developer has a `.env` (root). If missing, copy
   `.env.example` to `.env` and warn the user to fill it in (no
   automated value invention — see root `CLAUDE.md` §6).
2. Verify Docker is installed and the daemon is reachable.
3. Run the executable script `./scripts/Waz` which:
   - `docker compose build`
   - `docker compose up -d`
   - Polls `http://localhost:4000/health` until it returns 200 or
     a 60s timeout elapses.
   - Polls `http://localhost:5173/` until it returns 200.
   - Prints the local URLs.
4. Report what came up and what didn't. Do not silently mask
   failures — surface logs from any unhealthy container.

## When to use

- Beginning a local development session.
- After pulling new changes that affect the Docker build.
- To confirm the foundation slice is wired up before extending it.

## When NOT to use

- To deploy to any environment beyond the developer's machine. The
  foundation stack is local-first; deployment requires its own ADR.
- To run background workers that take external actions. Root
  `CLAUDE.md` §12 keeps those blocked.

## Expected output

```
Waz is up.
  Frontend:  http://localhost:5173
  Backend:   http://localhost:4000
  Health:    http://localhost:4000/health
  Postgres:  internal to compose network (no host port; placeholder, no schema)

Surface readiness:
  Google OAuth: connected  (or not-configured / disconnected)
  Apply / Send flows are gated by per-action approval — see ADR-0006.
```

No secrets are printed. The Google status line is derived from
`GET /api/google/status`, which redacts secrets at the server.

## Tear-down

`./scripts/Waz stop` (or `docker compose down`) stops every service.
`./scripts/Waz reset` additionally removes the Postgres volume — use
sparingly; it destroys local state.
