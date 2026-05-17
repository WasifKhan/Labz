# apps/frontend/

Waz's user-facing UI.

Stack (fixed by [`../../docs/adr/0002-foundation-stack.md`](../../docs/adr/0002-foundation-stack.md)):
**React 18 + Vite 5 + TypeScript 5.**

## Status — foundation slice

What exists:

- A single root page composed of typed `@waz/contracts` clients:
  - `TopBar` — `GET /health` status pill.
  - `WazPresence` + `WazPrompt` — central orb + `POST /api/chat`.
  - `GooglePanel` — `GET /api/google/status` plus Gmail / Calendar /
    Drive snippet cards. Disconnected state is rendered explicitly.
  - `JobsPanel` — one fixture listing per provider (Greenhouse /
    Lever / Ashby) wired to the application prepare → approval
    surface, never to a live job-board submission.
  - `ErrorBoundary` wraps each panel so one bad sub-tree never
    takes down the page.
- A small set of dark, accessible styles in `src/styles.css` plus
  the orb's own keyframes in `src/components/WazPresence.css`.
- The Vite dev server proxies `/health` and `/api/*` to the backend
  container so the browser never talks to a third party directly
  ([`./CLAUDE.md`](./CLAUDE.md) §2).

What does NOT exist:

- No approval surface, alert list, briefing surface, or memory
  inspection — those land once the runtime agents are implemented.
- No router, no state library beyond React's built-ins. Adding either
  is an ADR-able decision.
- No client-side persistence of anything (`localStorage` is unused).

## Development

```sh
# from repo root
./scripts/Waz                 # browser opens http://localhost:5173
# or, host-side (after `npm install` in apps/frontend and packages/contracts)
cd apps/frontend
npm run dev                   # vite, listens on 0.0.0.0:5173
npm run typecheck             # tsc --noEmit
```

Environment variables consumed:

| Var                      | Default                | Notes                                                                 |
|--------------------------|------------------------|-----------------------------------------------------------------------|
| `VITE_BACKEND_URL`       | empty                  | Production backend origin used by browser fetches when frontend/backend are split. |
| `VITE_PROXY_BACKEND_URL` | `http://backend:4000`  | Dev-server-only proxy target for `/api/*` and `/health`; useful for host-side Vite with `http://127.0.0.1:4000`. |

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
