# ADR-0004 — Google OAuth read-only foundation integration

- **Status:** Accepted
- **Date:** 2026-05-13
- **Owner:** Labeeb
- **Superseded-in-part by:** [ADR-0009](./0009-google-comprehensive-mutation.md) §1 (the read-only scope table is widened to the mutation scope set: `gmail.modify`, full `calendar`, full `drive`, `documents`, `contacts`). ADR-0004 §3 (server-side only), §4 (foundation-slice token storage), §6 (OAuth flow), §9 (audit), and §10 (modular structure) remain canonical.

## Context

The home page is intended to show small, real snippets from Labeeb's
own Google surfaces — Gmail, Calendar, Drive — so the foundation
slice has a tangible "Labz can see my life" moment without yet
authorizing any writes. Before any of that can happen, Labz needs:

1. A Google OAuth client and a redirect-URI flow it controls.
2. Scoped, least-privilege access — read-only per surface, requested
   per surface, never blanket account access.
3. A safe place to keep refresh tokens on the local dev box so the
   process can restart without re-consenting.
4. Graceful disconnected behaviour for every surface so the UI does
   not crash before tokens exist.

[ADR-0001](./0001-decisions-deferred.md) item #6 deferred the
secrets backend. This ADR does **not** un-defer it: tokens are
stored on the local filesystem under a git-ignored path, and that
path is documented as a foundation-slice-only mechanism. The
moment a deployment target is chosen ([ADR-0001](./0001-decisions-deferred.md)
item #3), the secrets backend must land before any token leaves
the laptop.

This ADR is **not** authorization to send mail, modify events, edit
files, or mutate any Google account state. Each of those is high-
or medium-risk under
[`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
and requires its own ADR plus the approval gate before any code is
written.

## Decision

1. **Authorized scope.** Google is authorized for **read-only**
   foundation snippets only. The specific authorized scopes are:

   | Surface  | Scope                                                        | Action class                  |
   |----------|--------------------------------------------------------------|-------------------------------|
   | Identity | `openid email profile`                                       | `google.identity.read`        |
   | Gmail    | `https://www.googleapis.com/auth/gmail.readonly`             | `google.gmail.snippet.read`   |
   | Calendar | `https://www.googleapis.com/auth/calendar.readonly`          | `google.calendar.snippet.read`|
   | Drive    | `https://www.googleapis.com/auth/drive.metadata.readonly`    | `google.drive.snippet.read`   |
   | Docs     | `https://www.googleapis.com/auth/documents.readonly`         | `google.docs.snippet.read`    |
   | Contacts | `https://www.googleapis.com/auth/contacts.readonly`          | `google.contacts.snippet.read`|

   Scope expansion (e.g., `gmail.modify`, `drive.file`, `calendar`)
   requires a new ADR. Removing a scope only requires a redeploy
   and a re-consent.

2. **Maps / location is deferred.** Google Maps and the location-
   history APIs use a different consent model (API keys plus
   user-side toggles) and have a distinct risk profile (location is
   Sensitive-class data per
   [`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md)).
   This ADR does **not** authorize either; they remain design-only
   and are listed as future integrations in
   [`../integrations/google.md`](../integrations/google.md) §10.

3. **Server-side only.** The client secret and any access/refresh
   token are read only inside the backend. The browser never sees
   either. The frontend interacts with `apps/backend/` exclusively.

4. **Token storage (foundation slice).** Tokens are persisted to a
   JSON file at `GOOGLE_TOKEN_PATH` (default
   `<repo>/data/google-tokens.json`). The `data/` tree is git-ignored
   by `.gitignore`. The file is created with mode `0600`. This is
   acceptable on Labeeb's laptop only; the secrets-backend ADR
   ([ADR-0001](./0001-decisions-deferred.md) item #6) must land
   before any non-local environment runs this code.

5. **Bootstrap from env (optional).** If `GOOGLE_REFRESH_TOKEN` is
   set when the process starts and no token file exists, the token
   store seeds itself from the env var. This lets a developer who
   already minted a token via the Google OAuth playground bring up
   the integration without re-running the consent flow. The env var
   is read once, never logged, and never copied back to the env.

6. **OAuth flow.**
   - `GET /api/google/auth/url` returns a Google consent URL with a
     state nonce stored server-side (in-memory; single-use; TTL
     10 min). `access_type=offline`, `prompt=consent`,
     `include_granted_scopes=true`.
   - `GET /api/google/auth/callback` exchanges the authorization
     code for tokens, persists them, and 302-redirects to a UI page
     (or returns a JSON success envelope when called with
     `Accept: application/json`).
   - `GET /api/google/status` reports whether Google is connected,
     which scopes the current tokens hold, and when they were
     minted.
   - `POST /api/google/disconnect` deletes the token file, emits an
     audit entry, and reports the disconnected state.

7. **Snippet endpoints.** Three thin read endpoints serve the home
   page:
   - `GET /api/google/gmail/recent` — up to 5 most recent inbox
     messages, returning sender display name, subject, snippet, and
     received-at timestamp.
   - `GET /api/google/calendar/upcoming` — up to 5 upcoming events
     from the primary calendar, returning summary, start, end, and
     a short location preview.
   - `GET /api/google/drive/recent` — up to 5 most recently
     modified files visible to the account, returning name, mime
     type, and modified-at timestamp.

   When no tokens are present, each endpoint returns a typed
   `disconnected` payload — never a 5xx — so the home page can
   render a clean disconnected state.

8. **Risk class.** Every action class above is **low-risk**: read-
   only, no external state change, reversible by definition.
   Personal-class data is touched on read; the audit-log entry
   records the scope used and the result count, never raw payloads.
   Per [`../risk-model/approval-gates.md`](../risk-model/approval-gates.md)
   read-only Personal-class snippets do not require per-action
   approval; the **consent at OAuth time** is the gate. Any future
   write surface is medium- or high-risk and is out of scope here.

9. **Audit.** Every successful or failed read appends an audit-log
   entry with: actor (`backend.services.google.<surface>`), action
   class, target (`google:<surface>:primary` or equivalent), scope
   used, query shape, result count, and outcome. No raw email
   bodies, calendar attendees, or file contents are stored in the
   audit log — only counts and per-record ids.

10. **Modular structure.** Connector code lives in
    `integrations/google/` (HTTP client, token store, surface
    clients). The backend service in
    `apps/backend/src/services/google/` is the thin caller that
    wires the connector into the route layer and the audit-log
    seam. This matches `integrations/CLAUDE.md` and keeps the swap
    point clean when the runtime's Identity / Permissioning agent
    eventually takes over credential brokerage.

## Consequences

What this unblocks:

- Real Gmail / Calendar / Drive previews on the Labz home page.
- A working OAuth surface that the eventual Identity agent can
  reuse.
- A concrete `read-only Personal-class data` audit path that the
  privacy/retention work can be validated against.

What this does **not** unblock (still requires its own ADR):

- Sending email, modifying events, editing/uploading files, or any
  Google-side mutation. Forbidden by root `CLAUDE.md` §12 and
  unchanged by this ADR.
- Wider scopes (`gmail.modify`, `drive.file`, `calendar`, etc.).
- Background polling / push notifications from Google.
- Long-term retention of fetched snippets — the foundation
  endpoints fetch on demand; nothing is cached to durable memory.
- Multi-account support.
- Google Maps / location.

Downsides accepted:

- Tokens on disk in a JSON file with `0600` permissions are
  acceptable for one user on one machine and unacceptable
  elsewhere. The README warns about this and the secrets-backend
  ADR is now a release blocker for any non-local environment.
- A specific vendor (Google) is fixed in code and config. The
  modular structure under `integrations/google/` keeps the swap
  cost bounded, but the contract types referenced by the frontend
  (`GoogleStatusResponse`, etc.) carry the name.

Docs updated as part of this ADR:

- `docs/integrations/google.md` is added (spec) and references this
  ADR for its `Authorized` status.
- `apps/backend/CLAUDE.md` — no change required; the rule
  "OpenAI is the only authorized LLM provider" still holds and
  Google is not an LLM provider.
- `.env.example` lists the additional Google env vars.
- `docs/context/open-questions.md` cross-links this ADR for the
  secrets-backend follow-up (item #6 still open).

## Alternatives considered

- **Use the `googleapis` SDK.** Rejected for the foundation slice:
  the SDK pulls in a large surface and a vendor-specific auth
  client. The endpoints we need (Gmail messages list/get, Calendar
  events list, Drive files list, OAuth token exchange) are
  trivially callable with `fetch`. The seam in
  `integrations/google/` is the swap point if the runtime later
  decides the SDK is worth its weight.
- **Skip persistent token storage; require a fresh consent each
  run.** Rejected: the home page would be empty after every
  restart, which obscures the actual snippets the slice is
  designed to demonstrate. The `0600` JSON file with a clear
  warning is the smaller evil.
- **Store tokens encrypted on disk with a passphrase.** Rejected
  for the foundation slice: it would invent a key-management
  scheme inside this ADR. The secrets-backend ADR will handle this
  properly.
- **Authorize Gmail only and defer Calendar / Drive / Docs /
  Contacts.** Rejected: the home page is meant to show all three,
  and the cost of adding the three read-only scopes at consent
  time is one extra checkbox each. We do **not** request any
  write scope.

## Open follow-ups

- Secrets-backend ADR ([ADR-0001](./0001-decisions-deferred.md)
  item #6). Blocking for any non-local environment.
- Durable audit-log storage ADR (deferred-item #11 in ADR-0001).
- Approval-gate ADR for the first Google **write** action class.
- Background-execution runtime ADR before any Google polling job.
- Google Maps / location ADR — design only today.
