# ADR-0022 — Public hosting, private access

- **Status:** Accepted
- **Date:** 2026-05-15
- **Owner:** Labeeb

## Context

Labz has been local-only since [ADR-0002](./0002-foundation-stack.md):
single-host Docker Compose, browser at `http://localhost:5173`,
no network exposure. Labeeb now wants to use Labz from machines other
than his primary laptop — a phone, a second computer, a friend's
machine — without rebuilding the local stack everywhere.

The product remains [single-user](./0007-labeeb-first-identity.md).
There is no multi-tenant model coming. The only requirement is:

> Labz must be reachable on the public internet (eventually at a
> domain such as `labz.ai`), but only Labeeb may sign in. Every other
> Google identity is rejected cleanly. No password / magic-link /
> demo / guest flow exists in production.

Existing root-`CLAUDE.md` rules — §5 (permissioning),
§12 (high-risk action blocklist), §16 (Labeeb-first transparency) —
apply unchanged. This ADR is **only** about the public-hosting +
sign-in surface; it does not weaken any existing permission rule.

## Decision

1. **Deployment is split.** The frontend (`apps/frontend`) ships
   as static assets to Vercel. The backend (`apps/backend`) ships
   as a Docker container to a persistent host — Render is the
   chosen reference target. Better-sqlite3 + Puppeteer-controlled
   Chromium + the 0600 token-store file make serverless
   incompatible.

2. **Sign-in is Google OAuth, scope `openid email profile` only.**
   This is a **second**, distinct OAuth client from the Gmail / Drive
   / Calendar client established by
   [ADR-0004](./0004-google-oauth-foundation.md) and extended by
   [ADR-0009](./0009-google-comprehensive-mutation.md). Reusing the
   API client for login would conflate two consent screens with
   wildly different scope footprints — that conflation is rejected.

3. **Allowlist of exactly one email.** `LABZ_ALLOWED_EMAIL` is the
   only address permitted to authenticate. Compared
   case-insensitively after trimming. Production refuses to start
   with this unset.

4. **Server-side enforcement is mandatory.** Every non-public route
   passes through an `onRequest` hook that verifies a session
   cookie signed by `AUTH_SESSION_SECRET` (HMAC-SHA256). Public
   paths: `/health`, `/ready`, `/api/auth/session`,
   `/api/auth/login`, `/api/auth/google/callback`,
   `/api/auth/logout`. Anything else returns 401 on missing /
   invalid / expired sessions. Client-side UI gating is in
   addition to — never instead of — the server gate.
   `NODE_ENV=development` requests that clearly originate from
   loopback (`localhost`, `127.0.0.1`, `::1`) are treated as the
   local operator surface and receive a synthetic Labeeb principal
   instead of requiring OAuth.

5. **Cookies.** Session cookie is `HttpOnly`,
   `SameSite=Lax` (configurable), `Secure` in production, signed
   with a >= 32-char secret. The OAuth state nonce uses a separate
   single-use cookie. Cookie `Domain` is configurable so a shared
   parent domain (`labz.ai` + `api.labz.ai`) can be used.

6. **Hard production guard.** A boot-time check refuses to start a
   `NODE_ENV=production` server with: missing client id / secret /
   session secret / allowed email; a session secret shorter than 32
   characters; `AUTH_COOKIE_SECURE=false`;
   `LABZ_ENABLE_DEV_AUTH_BYPASS=true`; or no app origin / allowed
   origins set. Failure mode is loud and specific so the operator
   can fix the misconfigured env without reading a stack trace.

7. **Rate limiting.** In-memory sliding-window limits on
   `/api/auth/login` (20/5min), `/api/auth/google/callback`
   (20/5min), and a default sensitive bucket (120/min). Single-user,
   so a per-IP keyspace is sufficient. Swap-point left for Redis
   when (if) horizontal scale ever becomes a goal.

8. **Audit logging on every attempt.** Login initiated, succeeded,
   rejected (allowlist / state / unverified email / no email /
   provider error), gate rejections, rate-limit hits, logouts.
   Logged metadata only — never the id_token, the access_token,
   the state nonce, or the cookie value.

9. **No dev bypass in production.** Local development on loopback
   opens without sign-in even when OAuth env vars are present, and
   local development without sign-in configured falls back to a
   warned-open gate. Production has no such fallback —
   `assertProductionAuthInvariants` is non-negotiable.

10. **Existing permission model is unchanged.** The session
    principal is always `labeeb`. Risk classification, approval
    gates, audit logs, hard prohibitions in root `CLAUDE.md` §12 —
    all still apply. The only thing this ADR changes is *whether
    the browser is allowed to reach Labz at all*.

## Consequences

- **Two OAuth clients in Google Cloud.** One for sign-in (this ADR),
  one for Gmail / Drive / Calendar access (ADR-0004 / 0009). Each
  has its own consent screen, its own client id / secret, its own
  redirect URI(s).
- **A new env var surface.** `LABZ_ALLOWED_EMAIL`,
  `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET`,
  `AUTH_SESSION_SECRET`, `AUTH_LOGIN_CALLBACK_URL`, `LABZ_APP_ORIGIN`,
  `AUTH_COOKIE_*`. Documented in
  [`docs/deployment/environment-variables.md`](../deployment/environment-variables.md).
- **Local development still works without sign-in.** Loopback
  requests in development open directly and `/api/auth/session`
  reports a synthetic Labeeb session so the SPA renders the home
  screen. Production is unaffected.
- **Cross-origin cookie flow.** When the frontend (Vercel) and
  backend (Render) are on different parent domains, the cookie
  needs `SameSite=None` + `Secure`. The recommended layout shares a
  parent (`labz.ai` for the SPA, `api.labz.ai` for the backend, with
  `AUTH_COOKIE_DOMAIN=.labz.ai`) so `SameSite=Lax` works and the
  OAuth top-level redirect carries cookies cleanly.
- **Vercel preview deployments are not auto-authorised.** Each
  preview origin must be added to `LABZ_ALLOWED_ORIGINS` (and to the
  Google OAuth client's redirect URIs) to be reachable. Leaving
  this off is the safe default — previews can be tested without
  sign-in by setting up a separate dev backend.
- **The audit log gains five new action classes.**
  `labz.auth.login.initiated`,
  `labz.auth.login.succeeded`,
  `labz.auth.login.rejected_*`,
  `labz.auth.logout`,
  `labz.auth.request.rejected`,
  `labz.auth.rate_limited`.

## Alternatives considered

- **Auth.js / NextAuth.** Rejected — this is not a Next.js app, and
  the entire OAuth + cookie flow we need is < 250 lines of code
  without a dependency.
- **Run everything on Vercel via serverless functions.** Rejected —
  better-sqlite3 requires a persistent filesystem; Puppeteer +
  Chromium requires a non-serverless runtime; the bootstrapped
  Google token store is a 0600 file. Forcing these into Vercel
  would require rewriting half the persistence layer.
- **Reuse the existing Gmail OAuth client for sign-in.** Rejected —
  the consent screen would request the full Gmail / Drive /
  Calendar scope set just to sign in, breaking the "least-privilege
  consent" model and confusing the user.
- **IP allowlist only.** Rejected — Labeeb works from multiple
  networks, and an IP allowlist is brittle in a way an
  identity-based check isn't.
- **A bearer-token preshared secret in the URL.** Rejected —
  cookies + signed sessions are more standard, harder to leak via
  referer / browser history, and integrate with the standard
  Logout pattern.

## Open follow-ups

- **Durable audit log for sign-in events.** Currently the
  in-memory ring buffer is acceptable (ADR-0001 deferred item #11
  has not been resolved). When the audit-tier ADR lands, sign-in
  events should be among the first persisted classes.
- **Per-device session revocation.** The session cookie has a `jti`
  field but the backend doesn't track an issued-jti list, so a
  remote logout currently means rotating `AUTH_SESSION_SECRET`.
  Acceptable for a single-user system; revisit when a second
  device's session needs to be killable independently.
- **Preview-deploy ergonomics.** Today, every Vercel preview origin
  must be added to `LABZ_ALLOWED_ORIGINS` and the Google OAuth
  client's redirect list. If preview velocity ever matters, a
  wildcard-prefix matcher (`*.labz-frontend.vercel.app`) is the
  natural extension — explicitly out of scope here.
