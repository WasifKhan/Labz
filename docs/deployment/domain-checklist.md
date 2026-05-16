# Final-domain checklist

When the final domain (e.g. `waz.ai`) is decided, this is the
shortest path to live. The codebase is already domain-agnostic;
nothing here requires a code change.

Recommended layout (matches everything pre-wired in `vercel.json` and
`render.yaml`):

- Frontend: `https://waz.ai`
- Backend:  `https://api.waz.ai`
- Cookie:   `Domain=.waz.ai` (so the SPA + backend share the cookie
  with `SameSite=Lax`).

## 1. DNS

Add the records the hosting providers tell you to add:

- Vercel: a CNAME (or A) for `waz.ai` to Vercel's edge.
- Render: a CNAME for `api.waz.ai` to the Render-provided host.

If you go subdomain-on-Vercel (`app.waz.ai`) and root-on-Render
(`waz.ai`), swap accordingly. The pre-wired config assumes the
frontend is the apex.

## 2. Hosting providers

### Vercel (frontend)

1. Project → **Settings → Domains**: add `waz.ai`.
2. **Settings → Environment Variables**:
   - `VITE_BACKEND_URL=https://api.waz.ai`
3. Redeploy (Vercel rebuilds the SPA with the new backend URL baked
   into the bundle).

### Render (backend)

1. Service → **Settings → Custom Domains**: add `api.waz.ai`.
2. **Environment**:
   - `WAZ_APP_ORIGIN=https://waz.ai`
   - `AUTH_LOGIN_CALLBACK_URL=https://api.waz.ai/api/auth/google/callback`
   - `AUTH_COOKIE_DOMAIN=.waz.ai`
   - `WAZ_ALLOWED_ORIGINS=` (only if you have additional preview
     origins to admit — e.g. `https://waz-preview.vercel.app`)
   - `GOOGLE_REDIRECT_URI=https://api.waz.ai/api/google/auth/callback`
     (this is the *existing* Gmail/Drive/Calendar client — not the
     sign-in client).
3. Render rebuilds and restarts; backend boot logs should show
   `auth.configured=true` and a successful `assertProductionAuthInvariants`.

## 3. Google OAuth clients

Both clients need the production callbacks added. See
[`google-oauth-setup.md`](./google-oauth-setup.md):

- **Sign-in client** → add redirect URI
  `https://api.waz.ai/api/auth/google/callback`.
- **Gmail / Drive / Calendar client** → add redirect URI
  `https://api.waz.ai/api/google/auth/callback`.

## 4. Smoke test

From a clean browser:

1. Visit `https://waz.ai`. The SPA should render the login screen
   (not the home page).
2. Click **Continue with Google**, sign in as
   `wasif.k1112@gmail.com`. Should land at `https://waz.ai/`.
3. Open dev-tools → Application → Cookies → `https://api.waz.ai`.
   Verify `waz_session` is present, `HttpOnly`, `Secure`, with
   `Domain=.waz.ai` and `SameSite=Lax`.
4. From an incognito window, try a *different* Google account.
   Should land at `https://waz.ai/access-denied?reason=rejected_allowlist`.
5. From a third browser, hit `https://api.waz.ai/api/status`
   directly without a session — expect a 401 envelope.

If any of those fail, work back through
[`google-oauth-setup.md`](./google-oauth-setup.md) §3 and the env-var
references in [`environment-variables.md`](./environment-variables.md).
