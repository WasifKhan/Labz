# Environment variables — Labz hosted deployment

Reference for the env vars added by
[ADR-0022](../adr/0022-public-hosting-private-access.md). Existing
vars (OpenAI, Google API OAuth, banking, jobs, etc.) are unchanged
— see `.env.example` at the repo root.

## Production (Render backend)

### Sign-in — required, refused at boot if missing

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | yes | `production`. |
| `LABZ_ALLOWED_EMAIL` | yes | The single Google email allowed to sign in. Compared case-insensitively. |
| `AUTH_GOOGLE_CLIENT_ID` | yes | OAuth client id for sign-in. **Distinct from** `GOOGLE_CLIENT_ID`. |
| `AUTH_GOOGLE_CLIENT_SECRET` | yes | Secret for the sign-in OAuth client. |
| `AUTH_SESSION_SECRET` | yes | HMAC secret, **>= 32 chars**. Generate with `openssl rand -hex 32`. |
| `AUTH_LOGIN_CALLBACK_URL` | yes | `https://<api-domain>/api/auth/google/callback`. Must be registered with the OAuth client. |
| `LABZ_APP_ORIGIN` | yes | The frontend origin, e.g. `https://labz.ai`. Used for CORS + the default `AUTH_POST_LOGIN_*` derivation. |
| `AUTH_COOKIE_SECURE` | yes | Must be `true` in production. |

### Sign-in — optional

| Variable | Default | Description |
|---|---|---|
| `AUTH_POST_LOGIN_REDIRECT` | `${LABZ_APP_ORIGIN}/` | Where to send the browser after a successful sign-in. |
| `AUTH_POST_LOGIN_FAILURE_REDIRECT` | `${LABZ_APP_ORIGIN}/access-denied` | Where to send the browser after a rejected sign-in. |
| `AUTH_LOGIN_PAGE_URL` | `${LABZ_APP_ORIGIN}/login` | Where unauthenticated browsers are sent. |
| `AUTH_COOKIE_NAME` | `labz_session` | Override only if there's a conflict. |
| `AUTH_COOKIE_DOMAIN` | host-only | Set to `.labz.ai` if frontend + backend share a parent domain (recommended). |
| `AUTH_COOKIE_SAMESITE` | `lax` | `lax` works for top-level OAuth; `none` requires `Secure=true` and is needed only for fully cross-site frontend/backend. |
| `AUTH_SESSION_TTL_SECONDS` | `604800` (7d) | Session lifetime. Clamped to [300, 2592000]. |
| `LABZ_ALLOWED_ORIGINS` | empty | Extra origins (e.g. preview deploys) allowed by CORS, comma-separated. |

### Sign-in — forbidden in production

| Variable | Behaviour |
|---|---|
| `LABZ_ENABLE_DEV_AUTH_BYPASS=true` | Refused at boot in production. Removes the auth gate in development only. |

### CORS / app origin

In production the server refuses to start without one of
`LABZ_APP_ORIGIN` or `LABZ_ALLOWED_ORIGINS` set; both can be combined.
The default `BACKEND_CORS_ORIGINS` (legacy) is still merged into the
allowlist for backwards compatibility.

## Production (Vercel frontend)

| Variable | Required | Description |
|---|---|---|
| `VITE_BACKEND_URL` | yes | Backend URL the SPA hits, e.g. `https://api.labz.ai`. Trailing slash is normalised. |

The frontend does not need any of the sign-in env vars. Everything
auth-related is server-side.

## Google API context OAuth

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
`GOOGLE_REFRESH_TOKEN`, and `GOOGLE_TOKEN_PATH` govern the Google API
connection used for Gmail, Calendar, Drive, Docs, and Contacts. This
OAuth client is distinct from the sign-in client, but it is pinned to
the same `LABZ_ALLOWED_EMAIL`. A token for any other Google account is
cleared locally and `/api/google/status` reports the mismatch instead
of letting Labz boot with the wrong context.

For startup personal context, configure the Drive folder ids:

| Variable | Purpose |
|---|---|
| `LABZ_DRIVE_TRUTH_OBJECTIVE_FOLDER_ID` | Stable factual context folder. |
| `LABZ_DRIVE_TRUTH_SUBJECTIVE_FOLDER_ID` | Values, opinions, and self-perception folder. |
| `LABZ_DRIVE_DIARY_FOLDER_ID` | Diary / recent-reflection folder. |

After scope changes, account mismatch, token revocation, or moving to a
new machine, delete `GOOGLE_TOKEN_PATH` if present and re-run
`/api/google/auth/url` while signed into `LABZ_ALLOWED_EMAIL`.

## Local development

Local dev is unchanged — `docker compose up` works as before. When
the browser is on `localhost` / loopback, Labz opens directly without
sign-in and the SPA receives a synthetic Labeeb session. With none of
the `AUTH_*` vars set, non-loopback development requests also fall
open with a warning. Set the OAuth vars only when you want to
exercise the real flow locally:

```sh
# .env (local)
AUTH_GOOGLE_CLIENT_ID=...apps.googleusercontent.com
AUTH_GOOGLE_CLIENT_SECRET=...
AUTH_SESSION_SECRET=$(openssl rand -hex 32)
LABZ_ALLOWED_EMAIL=labeeb.k1112@gmail.com
AUTH_LOGIN_CALLBACK_URL=http://localhost:4000/api/auth/google/callback
LABZ_APP_ORIGIN=http://localhost:5173
# AUTH_COOKIE_SECURE stays empty (false) in dev
```

Local OAuth clients accept `http://localhost:*` redirects without
special configuration, so the dev flow doesn't need a real domain.
