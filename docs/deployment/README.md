# Labz deployment

Labz is built around a split deployment (see
[ADR-0022](../adr/0022-public-hosting-private-access.md)).

## Production routing

As of 2026-05-19, the production frontend is the Vercel project
`labeeb-s-projects1/labz`, connected to GitHub
`WasifKhan/Labz` with production deployments from `main`.

- Canonical app domain: `https://labeeb-ai.com`
- Redirect domain: `https://www.labeeb-ai.com` -> `https://labeeb-ai.com`
- Backend origin compiled into the frontend:
  `https://api.labeeb-ai.com`
- Vercel environment variables live in the Vercel project settings;
  do not commit production values.
- Current DNS authority for `labeeb-ai.com` is the Google Domains /
  Squarespace-managed nameserver set
  `ns-cloud-d{1,2,3,4}.googledomains.com`.

- **Frontend** — Vercel. Static Vite build, custom domain. The
  repository-root `vercel.json` and `.vercelignore` make the Vercel
  project frontend-only even when the project is imported from the
  repo root.
- **Backend** — Render. Long-running Fastify + SQLite + Puppeteer
  container with a 1 GB persistent disk mounted at
  `/app/apps/backend/data`.
- **Sign-in** — Google OAuth, one email allowlist
  (`LABZ_ALLOWED_EMAIL = labeeb.k1112@gmail.com`). No password / magic
  link / demo / guest flow exists in production.

## Documents in this directory

- [`environment-variables.md`](./environment-variables.md) — full
  env-var reference (production + local).
- [`google-oauth-setup.md`](./google-oauth-setup.md) — how to set up
  the **two** Google OAuth clients (sign-in + Gmail/Drive/Calendar).
- [`domain-checklist.md`](./domain-checklist.md) — what to do once
  the final domain (e.g. `labz.ai`) is decided.
- [`deployment-guide.md`](./deployment-guide.md) — step-by-step
  Render + Vercel setup.

## At-a-glance

```
┌─────────────────────┐         HTTPS          ┌────────────────────────┐
│ apps/frontend       │  ───────────────────▶  │ apps/backend           │
│   Vercel            │  credentials: include  │   Render Docker        │
│   labeeb-ai.com      │                        │   api.labeeb-ai.com     │
│   Vite static       │                        │   Fastify + SQLite     │
└─────────────────────┘                        │   + Puppeteer          │
                                               └────────────────────────┘
                                                       ▲       ▲
                                                       │       │
                                          ┌────────────┘       └────────────┐
                                          │                                 │
                                  Google OAuth (sign-in)             Google OAuth (Gmail/
                                  scopes: openid email profile        Drive/Calendar)
                                                                      scopes: full API set
```

## Where Labz still depends on local-only resources

These are limitations of a hosted browser, not bugs. The hosted Labz
preserves them behind explicit "not configured / not connected"
states:

- **Twilio / mobile-bridge SMS** — needs an outbound provider env
  var. If unset, the Phone module shows "not configured".
- **Apple Health bridge** — local-only by definition. The Health
  module already handles the "not-configured" state per ADR-0007.
- **Puppeteer-driven apply flow** — runs server-side in the backend
  container (ADR-0018). No local-browser dependency.
- **OpenAI / Plaid / Google API keys** — all server-side env vars,
  not browser-visible.

If a feature genuinely requires Labeeb's local machine (e.g. opening
a file off his laptop), it stays local; the hosted instance must
surface the unavailability explicitly per ADR-0007 §5.5.

## Safety rules that still apply

This whole deployment surface is **only** about getting Labeeb's
browser to Labz from anywhere on the internet. None of the existing
permission rules change:

- Root `CLAUDE.md` §5 (permissioning + risk classes).
- Root `CLAUDE.md` §12 (high-risk-action blocklist; `JOB_BOARDS_LIVE`
  / `CAPTCHA_SOLVER_LIVE` still default off and are still ADR-gated).
- Root `CLAUDE.md` §16 (Labeeb-first transparency).
- Every Gmail / Drive / Calendar mutation still goes through its
  approval gate.
