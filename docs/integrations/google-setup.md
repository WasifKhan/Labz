# Google — Local Setup Guide

This is the practical "how do I actually connect Google?" companion
to the [Google integration spec](./google.md) and
[ADR-0004](../adr/0004-google-oauth-foundation.md). Follow it once
per dev machine.

> **Scope of this guide.** Local development on Labeeb's own laptop,
> using Labeeb's own Google account. **Read-only.** The integration
> does not send mail, edit events, or modify Drive files.
> Authorization for anything more is a separate ADR.

---

## 1. Create / pick a Google Cloud project

1. Open [console.cloud.google.com](https://console.cloud.google.com/).
2. Either pick an existing project or create one (any name; this
   guide assumes `labz-local`).
3. Note the project id.

## 2. Enable the APIs the integration uses

Under **APIs & Services → Library**, enable each of:

- **Gmail API**
- **Google Calendar API**
- **Google Drive API**
- (Optional, reserved scopes) **Google Docs API**, **People API** —
  enabling these now lets the consent screen accept all six scopes
  in one pass. Skipping them is safe; the corresponding panels will
  simply remain disabled.

You do **not** need to enable the Google Maps / Geolocation /
Timeline APIs. Maps/location is intentionally out of scope for
ADR-0004 (see `docs/integrations/google.md` §10).

## 3. Configure the OAuth consent screen

Under **APIs & Services → OAuth consent screen**:

1. User type: **External** (or Internal if you have a Google
   Workspace org and want this not to surface as "verifying").
2. App name: `Labz Local`. Support email: your own.
3. **Scopes**: add only the scopes the integration is authorized
   to use. Anything outside this list violates ADR-0004:

   - `openid`, `email`, `profile`
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/calendar.readonly`
   - `https://www.googleapis.com/auth/drive.metadata.readonly`
   - (optional) `https://www.googleapis.com/auth/documents.readonly`
   - (optional) `https://www.googleapis.com/auth/contacts.readonly`

   **Do not** add `gmail.modify`, `drive`, `calendar`, or any
   non-`.readonly` variant. The backend refuses tokens that come
   back with widened scopes.
4. Test users: add the Google account you'll log in with.

## 4. Create the OAuth 2.0 client

Under **APIs & Services → Credentials → Create credentials → OAuth client ID**:

1. Application type: **Web application**.
2. Name: `Labz Local Backend`.
3. **Authorized redirect URIs** — add exactly:

   ```
   http://localhost:4000/api/google/auth/callback
   ```

   If you run the backend on a different host/port, add that
   variant too. The redirect URI you ship in `GOOGLE_REDIRECT_URI`
   must match a value here byte-for-byte.

After clicking **Create**, copy the **Client ID** and **Client
secret**.

## 5. Populate `.env`

In the repo root, copy `.env.example` to `.env` if you haven't, and
fill in:

```bash
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
GOOGLE_REDIRECT_URI=http://localhost:4000/api/google/auth/callback

# Optional. If you minted a refresh token via the Google OAuth
# Playground for the same client, pasting it here lets the backend
# bootstrap a connected session on first boot — no browser hop.
GOOGLE_REFRESH_TOKEN=

# Local-only token storage. Path resolves against the backend CWD.
# The file is git-ignored via .gitignore (data/ entry).
GOOGLE_TOKEN_PATH=data/google-tokens.json

GOOGLE_SUCCESS_REDIRECT_URL=http://localhost:5173/?google=connected
GOOGLE_FAILURE_REDIRECT_URL=http://localhost:5173/?google=error
```

`.env` is git-ignored. Confirm:

```bash
git check-ignore -v .env
# .gitignore:9:.env       .env
```

## 6. Connect from the running app

Two options:

### A. Through the home page (recommended)

1. Start the stack (`./scripts/Labz` or `docker compose up`).
2. Open the home page; the Google panel reports "Not connected".
3. Click **Connect Google**. You'll bounce to the Google consent
   screen, confirm scopes, and come back to the success redirect.
4. Refresh: the panel now shows your account and live snippets.

### B. Direct curl

```bash
# Returns { url, state, expiresInSeconds, scopes }
curl -s http://localhost:4000/api/google/auth/url | jq .

# Paste the .url into a browser. After consent, the callback hits:
#   http://localhost:4000/api/google/auth/callback?code=...&state=...
# which 302s to the success redirect.

# Confirm:
curl -s http://localhost:4000/api/google/status | jq .
curl -s http://localhost:4000/api/google/gmail/recent | jq .
```

## 7. Token storage and lifecycle

- File: `data/google-tokens.json` (default; configurable via
  `GOOGLE_TOKEN_PATH`).
- Permissions: `0600` (owner read/write only). The store writes to
  `…tokens.json.tmp` and renames into place to avoid half-written
  files.
- Contents: access token, refresh token, expiry, scope string,
  token type, `savedAt`, and a `bootstrappedFromEnv` flag. **The
  file contains live credentials. Never commit it. Never paste it
  in chat.**
- Refresh: on demand. The backend refreshes the access token ~60s
  before expiry. Concurrent callers share a single in-flight
  refresh.
- Upstream revoke: clicking **Disconnect** also calls Google's
  `/revoke` endpoint best-effort. Revoking from `myaccount.google.com`
  is also fine — the next refresh attempt returns `invalid_grant`,
  the backend clears the file, and the UI returns to "Not connected".

This file-based storage is acceptable on Labeeb's laptop only. The
secrets-backend ADR (ADR-0001 deferred item #6) is required before
this code runs in any environment that isn't a single trusted
laptop.

## 8. Authorized scopes (reminder)

| Surface  | Scope                                                          | Risk class |
|----------|----------------------------------------------------------------|------------|
| Identity | `openid email profile`                                         | low        |
| Gmail    | `https://www.googleapis.com/auth/gmail.readonly`               | low        |
| Calendar | `https://www.googleapis.com/auth/calendar.readonly`            | low        |
| Drive    | `https://www.googleapis.com/auth/drive.metadata.readonly`      | low        |
| Docs     | `https://www.googleapis.com/auth/documents.readonly`           | low        |
| Contacts | `https://www.googleapis.com/auth/contacts.readonly`            | low        |

Why each one is needed and what it does **not** allow lives in
[`docs/integrations/google.md`](./google.md) §3.

## 9. Failure modes you may hit

| Symptom                                                                                   | Cause / fix                                                                                                                |
|-------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------|
| `GET /api/google/auth/url` returns 503 `service_unavailable`                              | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` not set. Re-check `.env` and restart the backend.                              |
| OAuth callback returns "Unknown or expired state parameter"                               | The 10-minute state nonce TTL elapsed, or the callback was retried. Click **Connect Google** again.                        |
| OAuth callback redirects to `?google=error&reason=scope_widened`                          | The consent screen has a non-readonly scope checked. Edit the consent screen and re-run. The backend refuses to persist.   |
| `/api/google/status` flips back to `disconnected` after a few hours                       | Refresh token revoked upstream or `invalid_grant`. Re-run the consent flow.                                                |
| Gmail / Calendar / Drive cards say "Not connected" even though `status` shows `connected` | The stored token is missing the specific scope (e.g., Drive scope absent). Re-run consent with all scopes checked.         |
| Snippet endpoint returns `upstream_error`                                                 | Rate limit or transient 5xx from Google. The audit log records the event; the UI will recover on next render.              |

## 10. What this does NOT enable

- Sending mail, modifying calendar events, editing/uploading Drive
  files, sharing files, modifying contacts, or any other write.
- Background polling. Snippet endpoints run on request only.
- Multi-account. One Google account at a time.
- Google Maps / location. Future ADR required.
