# Final-domain checklist

Production domain decision: `labeeb-ai.com`.

The codebase is domain-agnostic; normal domain changes should be
provider configuration plus env-var changes, not application code.

Recommended layout (matches everything pre-wired in `vercel.json` and
`render.yaml`):

- Frontend: `https://labeeb-ai.com`
- Backend:  `https://api.labeeb-ai.com`
- Cookie:   `Domain=.labeeb-ai.com` (so the SPA + backend share the cookie
  with `SameSite=Lax`).

Vercel project: `labeeb-s-projects1/labz`, connected to GitHub
`WasifKhan/Labz`, production branch `main`.

Current DNS authority for `labeeb-ai.com`: Google Domains /
Squarespace-managed nameservers
`ns-cloud-d1.googledomains.com` through
`ns-cloud-d4.googledomains.com`. Do not disturb unrelated DNS or
email records.

## 1. DNS

Required records:

- `A` record: `labeeb-ai.com` -> `76.76.21.21` (Vercel edge).
- `www.labeeb-ai.com`: use the exact record Vercel reports for the
  project. On 2026-05-19 Vercel reported
  `A www.labeeb-ai.com 76.76.21.21`.
- `CNAME` record: `api.labeeb-ai.com` -> the Render-provided backend
  host once the backend custom domain is configured.

Remove only conflicting apex `A` / `AAAA` records and `www` records
that still point at the previous site host. Preserve MX, TXT, and any
unrelated service records.

## 2. Hosting providers

### Vercel (frontend)

1. Project → **Settings → Domains**: add `labeeb-ai.com`.
2. Add `www.labeeb-ai.com` as a project domain redirecting to
   `labeeb-ai.com`.
3. **Settings → Environment Variables**:
   - `VITE_BACKEND_URL=https://api.labeeb-ai.com`
4. Redeploy (Vercel rebuilds the SPA with the new backend URL baked
   into the bundle).

### Render (backend)

1. Service → **Settings → Custom Domains**: add `api.labeeb-ai.com`.
2. **Environment**:
   - `LABZ_APP_ORIGIN=https://labeeb-ai.com`
   - `AUTH_LOGIN_CALLBACK_URL=https://api.labeeb-ai.com/api/auth/google/callback`
   - `AUTH_COOKIE_DOMAIN=.labeeb-ai.com`
   - `LABZ_ALLOWED_ORIGINS=` (only if you have additional preview
     origins to admit — e.g. `https://labz-preview.vercel.app`)
   - `GOOGLE_REDIRECT_URI=https://api.labeeb-ai.com/api/google/auth/callback`
     (this is the *existing* Gmail/Drive/Calendar client — not the
     sign-in client).
3. Render rebuilds and restarts; backend boot logs should show
   `auth.configured=true` and a successful `assertProductionAuthInvariants`.

## 3. Google OAuth clients

Both clients need the production callbacks added. See
[`google-oauth-setup.md`](./google-oauth-setup.md):

- **Sign-in client** → add redirect URI
  `https://api.labeeb-ai.com/api/auth/google/callback`.
- **Gmail / Drive / Calendar client** → add redirect URI
  `https://api.labeeb-ai.com/api/google/auth/callback`.

## 4. Smoke test

From a clean browser:

1. Visit `https://labeeb-ai.com`. The SPA should render the login screen
   (not the home page).
2. Click **Continue with Google**, sign in as
   `labeeb.k1112@gmail.com`. Should land at `https://labeeb-ai.com/`.
3. Open dev-tools → Application → Cookies → `https://api.labeeb-ai.com`.
   Verify `labz_session` is present, `HttpOnly`, `Secure`, with
   `Domain=.labeeb-ai.com` and `SameSite=Lax`.
4. From an incognito window, try a *different* Google account.
   Should land at `https://labeeb-ai.com/access-denied?reason=rejected_allowlist`.
5. From a third browser, hit `https://api.labeeb-ai.com/api/status`
   directly without a session — expect a 401 envelope.

If any of those fail, work back through
[`google-oauth-setup.md`](./google-oauth-setup.md) §3 and the env-var
references in [`environment-variables.md`](./environment-variables.md).
