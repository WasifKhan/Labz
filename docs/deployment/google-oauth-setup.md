# Google OAuth setup

Labz has **two** Google OAuth clients (ADR-0022 §2). Setting up
production sign-in is a one-time task.

## 1. Sign-in OAuth client (this ADR)

Scope: `openid email profile` only. Used for "Continue with Google"
on the login screen. Never given access to Gmail / Drive / Calendar.

In [Google Cloud Console](https://console.cloud.google.com/apis/credentials):

1. Pick the Labz project (or create one if it doesn't exist).
2. Configure the **OAuth consent screen**:
   - User type: **External**.
   - App name: `Labz`.
   - User support email + developer contact: Labeeb's email.
   - Authorised domains: the final domain (e.g. `labz.ai`).
   - Scopes: leave at `openid`, `.../auth/userinfo.email`,
     `.../auth/userinfo.profile`. **Do not** add Gmail / Drive /
     Calendar scopes to this consent screen — that's the other
     client.
   - Test users: while the app stays in "Testing" mode, add
     `labeeb.k1112@gmail.com`. Optionally publish to Production
     for a cleaner consent UI; it stays single-user either way
     because the server's allowlist gates access.
3. Create **OAuth client ID** → **Web application**:
   - Name: `Labz — sign-in`.
   - Authorised JavaScript origins: leave blank (the SPA never
     calls Google directly — the backend does the code exchange).
   - Authorised redirect URIs:
     - Local: `http://localhost:4000/api/auth/google/callback`
     - Production: `https://<api-domain>/api/auth/google/callback`
       — e.g. `https://api.labz.ai/api/auth/google/callback`.
4. Copy the client id + client secret. Set them as
   `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` in the
   Render dashboard.

## 2. Gmail / Drive / Calendar OAuth client (existing — ADR-0004 / ADR-0009)

Distinct from the sign-in client. Scope: the full ADR-0009 set
(Gmail modify, Calendar, Drive, Documents, Contacts, identity).

This client already exists from prior ADRs; setting up hosted Labz
does **not** require touching it, except to add the production
redirect URI:

- `https://<api-domain>/api/google/auth/callback`

(Note the path: `/api/google/auth/callback`, not
`/api/auth/google/callback`. Two different clients, two different
callbacks.)

## 3. Verifying the setup

1. Deploy the backend with the env vars set.
2. Open the frontend's `/login` route.
3. Click **Continue with Google**, sign in with
   `labeeb.k1112@gmail.com`. The browser should land on `/` with the
   home screen rendered.
4. Try again in an incognito window with a *different* Google
   account. The browser should land on `/access-denied?reason=rejected_allowlist`.
5. Check the backend's audit log
   (`curl https://<api-domain>/api/audit` after signing in) — both
   the success and the rejected attempt should appear as
   `labz.auth.login.*` entries.

## Troubleshooting

- **`redirect_uri_mismatch`** — the URL the backend sent in the
  consent step doesn't exactly match a registered URI. Re-check
  trailing slashes; Google is exact-match.
- **Browser redirects to `/access-denied?reason=rejected_state`** —
  the state cookie didn't survive the OAuth round-trip. Usually
  caused by a mismatch between `AUTH_COOKIE_DOMAIN` and the actual
  request domain, or `AUTH_COOKIE_SAMESITE=strict` blocking the
  top-level redirect. Set `AUTH_COOKIE_SAMESITE=lax` and either
  unset `AUTH_COOKIE_DOMAIN` (host-only) or set it to the shared
  parent domain.
- **Backend refuses to start with "Production deploy refused"** —
  read the error; it lists exactly which env var is missing /
  invalid.
