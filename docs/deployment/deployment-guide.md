# Deployment guide

Step-by-step Render (backend) + Vercel (frontend) setup. Domain
finalisation lives in [`domain-checklist.md`](./domain-checklist.md);
this guide gets you to "Labz on the internet" using the providers'
generated subdomains first.

## Prereqs

- A GitHub remote for the repo (Render and Vercel both deploy from
  Git).
- An OpenAI API key (for chat + voice + Gmail draft suggest).
- An existing Google OAuth client for Gmail/Drive/Calendar
  (ADR-0004 / ADR-0009) — pre-existing if you've been running Labz
  locally.
- A second Google OAuth client for sign-in
  ([`google-oauth-setup.md`](./google-oauth-setup.md)).

## 1. Backend → Render

1. **Sign in to Render**, connect the GitHub repo.
2. **New → Blueprint** and point it at `render.yaml` at the repo
   root. Render detects:
   - Docker build from `apps/backend/Dockerfile`.
   - Persistent disk `labz-backend-data` (1 GB) at
     `/app/apps/backend/data`.
   - Health check at `/health`.
3. After the first deploy, set the `sync: false` env vars in the
   Render dashboard:
   - `AUTH_GOOGLE_CLIENT_ID`
   - `AUTH_GOOGLE_CLIENT_SECRET`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
   - `GOOGLE_REDIRECT_URI` =
     `https://<render-host>/api/google/auth/callback`
   - `OPENAI_API_KEY`
   - `LABZ_APP_ORIGIN` = the Vercel URL you'll get in step 2
   - `AUTH_LOGIN_CALLBACK_URL` =
     `https://<render-host>/api/auth/google/callback`
   - `AUTH_POST_LOGIN_REDIRECT` = `${LABZ_APP_ORIGIN}/`
   - `AUTH_POST_LOGIN_FAILURE_REDIRECT` =
     `${LABZ_APP_ORIGIN}/access-denied`
   - Optional: `AUTH_COOKIE_DOMAIN` once you have a final domain.
4. Render generates `AUTH_SESSION_SECRET` automatically
   (`generateValue: true` in `render.yaml`) and stores it in the
   secret store.
5. Confirm: `https://<render-host>/health` returns
   `{ status: "ok", ... }`. The backend boot log should show
   `auth.configured=true`.

## 2. Frontend → Vercel

1. **Sign in to Vercel**, connect the same GitHub repo.
2. **Import Project** → leave the root directory at the repository
   root. The root `vercel.json` builds only `packages/contracts` and
   `apps/frontend`, and the root `.vercelignore` excludes the
   persistent-host backend from the Vercel upload.
3. Project → **Settings → Environment Variables**:
   - `VITE_BACKEND_URL` = `https://<render-host>` (use the production
     environment; you can also set a different value for previews).
4. Trigger a deploy. Vercel uses the build / install / output
   commands from the root `vercel.json`.
5. Confirm: visiting `https://<vercel-host>/` renders the login
   screen (not the home page) and the *Continue with Google* button
   is enabled.

## 3. Add callback URLs to Google

In Google Cloud Console → OAuth client (sign-in), add the
authorised redirect URI
`https://<render-host>/api/auth/google/callback`. Save.

(Repeat for the Gmail/Drive/Calendar client at
`https://<render-host>/api/google/auth/callback` — that's a
different client, different path.)

## 4. End-to-end smoke

From a clean browser:

1. Visit `https://<vercel-host>/`.
2. Click **Continue with Google**, sign in as
   `labeeb.k1112@gmail.com`.
3. You should land at `https://<vercel-host>/` with the home
   screen.
4. From an incognito window, try a *different* Google account. You
   should land at `/access-denied?reason=rejected_allowlist`.

If any step fails, check:

- Backend logs (Render dashboard → Logs) for the
  `Production deploy refused` block — it names the missing env var.
- Browser dev-tools → Network → `/api/auth/session` and
  `/api/auth/google/callback` responses.
- The Google OAuth client's authorised redirect URIs (exact match,
  trailing slash matters).

## 5. Automated deploys

Both Render and Vercel are wired to auto-deploy on push to `main`
(see `render.yaml#autoDeploy: true` and Vercel's default GitHub
integration). Future code changes ship automatically. To pause
deploys, toggle in each dashboard.

## 6. Local dev still works

`docker compose up` brings up the same stack with the auth gate
falling open. To exercise the real flow locally, set the
`AUTH_*` vars in `.env`
(see [`environment-variables.md`](./environment-variables.md)
§ "Local development") and add
`http://localhost:4000/api/auth/google/callback` to the sign-in
OAuth client.
