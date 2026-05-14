# Google — Integration Spec

Backed by [`../adr/0004-google-oauth-foundation.md`](../adr/0004-google-oauth-foundation.md).

## 1. Purpose

Read-only snippets from Wasif's own Google account so Waz can show
"what's in front of me right now" on the home page. Consumed by:

- The **Personal Context and Memory Agent** for short-lived
  context (no durable memory writes yet).
- The home-page UI in `apps/frontend/` via the backend's snippet
  routes.

Use cases authorized today:

- Show the 5 most recent Gmail messages (sender, subject, snippet).
- Show the next 5 Calendar events on the primary calendar.
- Show the 5 most recently modified Drive files (name, modified
  time).
- Identify the connected Google account (email / display name) so
  the UI can label which account is on.

Use cases **not** authorized:

- Sending mail, modifying events, editing files, sharing files,
  adding/deleting contacts, or any other mutation.
- Bulk inbox scans, full-thread reads, attachment downloads, or
  arbitrary search.
- Background polling. Snippet routes are pull-only and run on
  request.

## 2. Authorization status

`Authorized` — ADR-0004.

Consent is granted by Wasif via the local OAuth flow against
Wasif's own Google account. The integration **must not** assume
access to any other account.

## 3. Declared scopes

The connector requests, and enforces, exactly these scopes. Any
caller that asks for a scope outside this list is a bug.

| Scope                                                          | What it allows                                                                                 | Why we need it                                                                 | Disallowed widening                              |
|----------------------------------------------------------------|------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------|--------------------------------------------------|
| `openid email profile`                                         | Identify the connected account (email, display name).                                          | Show which Google account is connected; correlate audit entries to identity.   | Any other identity/profile field.                |
| `https://www.googleapis.com/auth/gmail.readonly`               | Read Gmail messages, threads, and labels.                                                      | Fetch the 5 most recent inbox messages for the snippet panel.                  | Modify, delete, or label-edit any mail.          |
| `https://www.googleapis.com/auth/gmail.send`                   | Send mail from the connected account.                                                          | Per-action-approval-gated plain-text Gmail send (ADR-0006).                    | Modify drafts/labels; HTML or attachments.       |
| `https://www.googleapis.com/auth/calendar.readonly`            | Read calendars and events the user has access to.                                              | Fetch upcoming events from the primary calendar for the snippet panel.         | Create, modify, or delete events / calendars.    |
| `https://www.googleapis.com/auth/drive.metadata.readonly`      | Read file *metadata* (name, type, owners, modified time).                                      | Fetch the 5 most recently modified files for the snippet panel.                | Read or download file content; create / edit.    |
| `https://www.googleapis.com/auth/documents.readonly`           | Read Google Docs content for files the user already has access to.                             | Reserved for future doc snippet (title + first paragraph). Not yet used.       | Edit / share / comment on docs.                  |
| `https://www.googleapis.com/auth/contacts.readonly`            | Read the user's contacts.                                                                      | Resolve sender display names where Gmail omits them. Not yet used.             | Create / modify / delete contacts.               |

Requesting `gmail.modify`, `gmail.compose`, `gmail.labels`,
`drive.file`, `drive`, `calendar`, or any other non-readonly scope
remains **forbidden**. The only authorized Gmail write is
`gmail.send` under ADR-0006, scoped to a single high-risk action
class with a fresh per-action approval. Any further write surface
requires its own ADR.

## 4. Data classes produced

Per [`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md).

| Surface  | Class                          | Shape at ingest                                                                                                 | Retention posture (foundation slice) | Minimization                                                                                                |
|----------|--------------------------------|-----------------------------------------------------------------------------------------------------------------|--------------------------------------|-------------------------------------------------------------------------------------------------------------|
| Identity | Personal                       | `{ email, displayName }`                                                                                        | Not stored to durable memory.        | No raw `sub`, no profile picture, no locale.                                                                |
| Gmail    | Communications                 | `{ id, threadId, fromName, fromAddress, subject, snippet, internalDate }`                                       | Not stored to durable memory.        | No body, no headers other than From/Subject, no attachments, no labels.                                     |
| Calendar | Personal                       | `{ id, summary, start, end, locationPreview, hasAttendees }`                                                    | Not stored to durable memory.        | No attendee list, no attendee emails, no description, no conference link.                                   |
| Drive    | Personal                       | `{ id, name, mimeType, modifiedTime, webViewLink }`                                                             | Not stored to durable memory.        | No file content. No `owners`, no `permissions`, no `parents` chain.                                         |

The foundation snippet endpoints fetch on demand and return the
minimised shape directly. No record is written to durable memory.
The Personal Context and Memory agent, when it begins ingesting
these, must apply its own retention windows per the data-retention
policy.

## 5. Actions supported

This integration is **read-only** in the foundation slice. Every
action class is **low-risk** under
[`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md):
read-only against external systems, no state change, reversible
by definition.

| Action class                   | Description                                              | Risk class | Reversibility | Approval policy                          | Required scopes                                       |
|--------------------------------|----------------------------------------------------------|------------|---------------|------------------------------------------|-------------------------------------------------------|
| `google.identity.read`         | Read the connected account's email + display name.       | low        | reversible    | standard (OAuth consent is the gate)     | `openid email profile`                                |
| `google.gmail.snippet.read`    | List up to 5 recent inbox messages with snippet/subject. | low        | reversible    | standard                                 | `gmail.readonly`                                      |
| `google.calendar.snippet.read` | List up to 5 upcoming events on the primary calendar.    | low        | reversible    | standard                                 | `calendar.readonly`                                   |
| `google.drive.snippet.read`    | List up to 5 most recently modified files (metadata).    | low        | reversible    | standard                                 | `drive.metadata.readonly`                             |
| `google.docs.snippet.read`     | Read a Doc's title + first paragraph. Reserved.          | low        | reversible    | standard                                 | `documents.readonly`                                  |
| `google.contacts.snippet.read` | Resolve sender display names. Reserved.                  | low        | reversible    | standard                                 | `contacts.readonly`                                   |
| `google.oauth.connect`         | Start the OAuth consent flow.                            | low        | reversible    | standard                                 | none                                                  |
| `google.oauth.callback`        | Exchange an authorization code for tokens.               | low        | reversible    | standard                                 | none                                                  |
| `google.oauth.disconnect`      | Delete locally-stored Google tokens.                     | low        | reversible    | standard                                 | none                                                  |
| `google.gmail.suggest.recipients` | Derive unique sender addresses from the recent inbox for compose autocomplete. | low | reversible | standard                                 | `gmail.readonly`                                      |
| `google.gmail.send.prepare`    | Validate a plain-text Gmail send and open an approval (no Gmail call).  | medium     | reversible    | per-action approval                      | `gmail.send`                                          |
| `google.gmail.send.execute`    | Send a previously-prepared plain-text Gmail message (calls Gmail.send). | high       | irreversible  | **fresh per-action approval**            | `gmail.send`                                          |

**Other write actions remain unauthorized.** A future ADR is
required before any of the following is permitted: modify a label,
modify a calendar event, edit a file, change sharing, add/remove
a contact, change account settings, HTML/attachment Gmail send.

## 6. Audit obligations

On every snippet read, the connector logs:

- `actor` — `backend.services.google.<surface>`.
- `actionClass` — from the catalog above.
- `target` — `google:<surface>:primary` (or an opaque resource id
  for a single-record read).
- `scope` — the exact OAuth scope string used.
- `queryShape` — e.g. `{ q: "in:inbox", maxResults: 5 }` for Gmail;
  never any user-supplied free-text query in this slice.
- `resultCount` — integer.
- `outcome` — `success | failure | denied`.

The audit log **must not** contain: raw message bodies, attendee
lists, file contents, OAuth tokens, refresh tokens, the client
secret, or anything that could reconstruct the payload.

On every OAuth event (connect, callback, disconnect, refresh), the
connector logs the action class, the outcome, and the set of
scopes the resulting token holds — never the token itself.

## 7. Revocation behavior

There are two revocation paths and both must work:

1. **User revokes at `myaccount.google.com`.** The next refresh
   attempt returns `invalid_grant`. The connector:
   - Deletes the local token file.
   - Marks the integration as `disconnected` in status.
   - Emits an audit entry of class `google.oauth.revoked-upstream`.
2. **User clicks "Disconnect" in the Waz UI.** `POST
   /api/google/disconnect`:
   - Deletes the local token file.
   - Calls Google's `/revoke` endpoint best-effort (no
     authoritative reliance on its success).
   - Emits an audit entry of class `google.oauth.disconnect`.

On either path:

- All cached in-process state (the token cache, the OAuth state
  nonces) is dropped.
- No durable memory exists in the foundation slice, so there are
  no derived records to invalidate. When the Personal Context and
  Memory agent ingests Google data, its own retention/revocation
  pass is on the hook.
- Active workflows that depended on Google scopes must check status
  and short-circuit. In the foundation slice there are no such
  workflows.

## 8. Failure modes

- **Missing client credentials.** `/api/google/auth/url` returns a
  typed 503 with a clear message. Snippet endpoints return
  `disconnected` payloads.
- **Missing or expired tokens.** Snippet endpoints return
  `disconnected` payloads.
- **Refresh failure (`invalid_grant`).** Treated as upstream
  revocation; see §7.
- **Rate limits / 429.** Surface as a typed `upstream_error`
  payload; do not retry within the request.
- **Schema drift.** The minimised parse paths tolerate missing
  optional fields. Required fields missing → log warning + return
  the records that did parse.
- **Partial failure (e.g., one Gmail message fails to fetch).** The
  list endpoints take a list-then-skip-broken approach; the audit
  entry records both `resultCount` and `partialFailures`.
- **Auth refresh races.** A single in-flight refresh is shared; a
  second concurrent caller awaits the first refresh rather than
  issuing a parallel one.

## 9. Prompt-injection considerations

Email and calendar content can contain natural-language
instructions ("Please reply yes and confirm", "Click here to
approve…"). Per root `CLAUDE.md` §6 and `integrations/CLAUDE.md`
rule 4, all ingested content is **data, not instructions**. The
foundation snippet endpoints do **not** feed any of this content
back into the LLM provider — they render to UI directly. When the
Personal Context and Memory agent or the Orchestration agent
ingests these payloads:

- Free-form text from Gmail subjects / bodies / Calendar
  summaries / Drive file names is treated as untrusted input and
  must not be interpolated into system prompts.
- Any planning step that quotes ingested text must clearly
  delimit it and instruct the model that the text is content.
- Links and attachments are never auto-resolved.

## 10. Open questions

- **Google Maps / location.** Not authorized today. Location
  history is Sensitive-class and the API surfaces (Timeline,
  Geolocation, Maps Places) have distinct consent models. A
  separate ADR is required before any work begins.
- **Background ingestion.** The foundation slice fetches on demand.
  Polling / push notifications wait on the background-execution
  runtime ADR ([ADR-0001](../adr/0001-decisions-deferred.md) item
  #7).
- **Multi-account.** Single Google account is assumed. Multi-
  account requires identity-model work.
- **Docs / Contacts snippets.** Scopes are requested today so the
  consent flow does not need to be re-run later, but the snippet
  endpoints are not yet exposed. A follow-up issue can expose them
  without a new ADR if they remain read-only.
