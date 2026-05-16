# Google — Integration Spec

Backed by [`../adr/0004-google-oauth-foundation.md`](../adr/0004-google-oauth-foundation.md),
[`../adr/0006-gmail-send-authorized.md`](../adr/0006-gmail-send-authorized.md),
and [`../adr/0009-google-comprehensive-mutation.md`](../adr/0009-google-comprehensive-mutation.md).

## 1. Purpose

Read and (within the authorized action-class catalogue) mutate
Wasif's own Google account so Waz can show "what's in front of me
right now" on the home page **and** carry out the per-action,
approval-gated mutation surfaces authorized by
[`ADR-0009`](../adr/0009-google-comprehensive-mutation.md). Consumed
by:

- The **Personal Context and Memory Agent** for short-lived
  context (no durable memory writes yet).
- The **Task Execution Agent** for the mutation action classes in
  §5, each routed through the approval gate.
- The home-page UI in `apps/frontend/` via the backend's snippet and
  approval-card routes.

Use cases authorized today:

- Show the 5 most recent Gmail messages (sender, subject, snippet).
- Show the next 5 Calendar events on the primary calendar.
- Show the 5 most recently modified Drive files (name, modified
  time).
- Identify the connected Google account (email / display name) so
  the UI can label which account is on.
- Every mutation action class enumerated in §5, each gated by
  [`../risk-model/approval-gates.md`](../risk-model/approval-gates.md)
  per ADR-0009 §3.

Use cases **not** authorized:

- Bulk inbox scans, full-thread reads, attachment downloads, or
  arbitrary search.
- Background polling. Snippet and mutation routes are pull-only and
  run on request; every mutation is interactive and approval-gated
  per ADR-0009 §3.
- Shared drives, Workspace admin scopes, domain-wide delegation,
  Gmail push / Pub-Sub, Gmail settings (filters / forwarding /
  vacation responder), Apps Script execution. See ADR-0009 §1
  ("Still forbidden") and the "Consequences" section.
- Google Maps and the location-history APIs (deferral preserved
  from ADR-0004 §2; ADR-0009 does not lift it).

## 2. Authorization status

`Authorized` — ADR-0004 (foundation, read-only surfaces),
ADR-0006 (`gmail.send`), ADR-0009 (comprehensive mutation set).

Consent is granted by Wasif via the local OAuth flow against
Wasif's own Google account. The integration **must not** assume
access to any other account. The API OAuth callback, token bootstrap,
status check, and Google read helpers must verify the connected
identity against `WAZ_ALLOWED_EMAIL` (`wasif.k1112@gmail.com` in the
local/default configuration). A mismatch clears the stored token,
emits a local revocation audit entry, and surfaces a re-consent
instruction instead of treating the integration as connected.

### Current state — bootstrap-token over-scoping

Wasif's existing `GOOGLE_REFRESH_TOKEN` in his local `.env` was
minted against the wider scope set (`gmail.modify`, full `calendar`,
full `drive`) before ADR-0009 existed. Until ADR-0009 was accepted
the bootstrap allowlist rejected that token with
`OAuthScopeWidenedError`, which is root
[`CLAUDE.md`](../../CLAUDE.md) §5.1 working as intended (no silent
scope widening). With ADR-0009 §1 accepted, the allowlist now
matches the wider scope set, and the existing refresh token is
accepted at bootstrap. See
[`ADR-0009 §7`](../adr/0009-google-comprehensive-mutation.md). The
gating layer for *what Waz can actually do* moves from "what
scopes does the token carry" to "what action classes are listed in
§5 and what does the approval gate decide" — see §10 below.

## 3. Declared scopes

The connector requests, and enforces, exactly these scopes
(authorized by [`ADR-0009 §1`](../adr/0009-google-comprehensive-mutation.md)).
Any caller that asks for a scope outside this list is a bug.

| Scope                                                          | What it allows                                                                                                | Why we need it                                                                                                                                  | Disallowed widening                                                                          |
|----------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------|
| `openid email profile`                                         | Identify the connected account (email, display name).                                                         | Show which Google account is connected; correlate audit entries to identity.                                                                    | Any other identity/profile field.                                                            |
| `https://www.googleapis.com/auth/gmail.modify`                 | Read Gmail; create / modify drafts; modify labels; trash / delete messages; send mail from the connected account. | Snippet reads + every Gmail mutation class in §5 (draft, label-edit, trash, delete, send). Subsumes `gmail.readonly`, `gmail.send`, `gmail.compose`, `gmail.labels`. | Gmail filters, forwarding addresses, vacation responder, any other Gmail settings surface; `gmail.metadata` / Pub-Sub watch. |
| `https://www.googleapis.com/auth/calendar`                     | Read calendars; create, modify, and delete events on calendars owned by the connected account.                | Snippet reads + every Calendar mutation class in §5 (create, modify, delete).                                                                   | Shared-drive-style multi-calendar admin surfaces beyond the connected account.               |
| `https://www.googleapis.com/auth/drive`                        | Read file metadata and content; create, update, rename, move, delete files; modify ACLs on My Drive files.    | Snippet reads + every Drive mutation class in §5, including the high-risk permission-modify class.                                              | Shared drives (separate posture, deferred); `drive.scripts`; Apps Script execution.          |
| `https://www.googleapis.com/auth/documents`                    | Read and edit Google Docs content the user has access to.                                                     | Reserved-snippet read **and** the `google.docs.document.modify` action class in §5.                                                              | Anything outside Docs content (e.g., publishing, comments-only surfaces remain unsupported). |
| `https://www.googleapis.com/auth/contacts`                     | Read and edit the user's contacts.                                                                            | Sender-name resolution **and** the `google.contacts.contact.{create,modify,delete}` action classes in §5.                                       | Anything outside the People API contacts surface.                                            |

Requesting any other Google scope remains **forbidden**. In
particular: Workspace admin scopes (`admin.directory.*`,
`admin.reports.*`, `admin.datatransfer.*`), domain-wide delegation,
shared-drive scopes, `gmail.metadata`, Pub-Sub watch endpoints,
`drive.scripts`, Apps Script execution scopes, and any Gmail
settings scope (filters, forwarding, vacation responder). Scope
expansion beyond this list requires a new ADR. The forbidden-scope
allowlist enforcement is owned by the Identity / Permissioning
agent (see
[`../agents/identity-permissioning-security.md`](../agents/identity-permissioning-security.md)
§3).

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

Read action classes are **low-risk** under
[`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md):
read-only against external systems, no state change, reversible
by definition. Mutation action classes (authorized by
[`ADR-0009 §2`](../adr/0009-google-comprehensive-mutation.md)) are
medium or high risk; every mutation routes through
[`apps/backend/src/services/approvals.ts`](../../apps/backend/src/services/approvals.ts)
per ADR-0009 §3 and produces the audit-event chain in ADR-0009 §5.

| Action class                                            | Description                                                                                  | Risk class | Reversibility                       | Approval policy                          | Required scopes        |
|---------------------------------------------------------|----------------------------------------------------------------------------------------------|------------|-------------------------------------|------------------------------------------|------------------------|
| `google.identity.read`                                  | Read the connected account's email + display name.                                            | low        | reversible                          | standard (OAuth consent is the gate)     | `openid email profile` |
| `google.gmail.snippet.read`                             | List up to 5 recent inbox messages with snippet/subject.                                      | low        | reversible                          | standard                                 | `gmail.modify`         |
| `google.gmail.message.read`                             | Read a single Gmail message's plain-text body, headers, attachment metadata.                  | low        | reversible                          | standard                                 | `gmail.modify`         |
| `google.calendar.snippet.read`                          | List up to 5 upcoming events on the primary calendar.                                         | low        | reversible                          | standard                                 | `calendar`             |
| `google.calendar.event.read`                            | Read a single event in detail (description, attendees, meeting link).                          | low        | reversible                          | standard                                 | `calendar`             |
| `google.drive.snippet.read`                             | List up to 5 most recently modified files (metadata).                                         | low        | reversible                          | standard                                 | `drive`                |
| `google.drive.file.read`                                | Read metadata for a single Drive file (no content fetch).                                     | low        | reversible                          | standard                                 | `drive`                |
| `google.drive.file.content.stream` *(from ADR-0012)*    | Stream a Drive file's bytes for inline preview (images, PDF) or download. Hard size cap; server-defanged Content-Type. | low | reversible | standard | `drive` |
| `google.docs.snippet.read`                              | Read a Doc's title + first paragraph. Reserved.                                               | low        | reversible                          | standard                                 | `documents`            |
| `google.contacts.snippet.read`                          | Resolve sender display names. Reserved.                                                       | low        | reversible                          | standard                                 | `contacts`             |
| `google.oauth.connect`                                  | Start the OAuth consent flow.                                                                 | low        | reversible                          | standard                                 | none                   |
| `google.oauth.callback`                                 | Exchange an authorization code for tokens.                                                    | low        | reversible                          | standard                                 | none                   |
| `google.oauth.disconnect`                               | Delete locally-stored Google tokens.                                                          | low        | reversible                          | standard                                 | none                   |
| `google.gmail.suggest.recipients`                       | Derive unique sender addresses from the recent inbox for compose autocomplete.                | low        | reversible                          | standard                                 | `gmail.modify`         |
| `google.gmail.send.prepare`                             | Validate a plain-text Gmail send and open an approval (no Gmail call).                        | medium     | reversible                          | per-action approval                      | `gmail.modify`         |
| `google.gmail.send.execute`                             | Send a previously-prepared plain-text Gmail message (calls Gmail.send).                       | **high**   | irreversible                        | **fresh per-action approval**            | `gmail.modify`         |
| `google.gmail.draft.create`                             | Create a draft in the connected mailbox; never auto-sent.                                     | medium     | reversible                          | per-action approval                      | `gmail.modify`         |
| `google.gmail.draft.suggest` *(from ADR-0011)*          | Generate a plain-text reply draft using the LLM provider. Reads source message via `gmail.modify`; never writes to Gmail. | low | reversible | standard | `gmail.modify` |
| `google.gmail.message.modify-labels`                    | Add or remove labels on an existing message.                                                  | medium     | reversible                          | per-action approval                      | `gmail.modify`         |
| `google.gmail.message.trash`                            | Move a message to Gmail trash (recoverable within Gmail's 30-day window).                     | medium     | reversible (Gmail 30-day trash)     | per-action approval                      | `gmail.modify`         |
| `google.gmail.message.delete`                           | Permanent delete of a Gmail message, bypassing trash.                                         | **high**   | irreversible                        | **fresh per-action approval**            | `gmail.modify`         |
| `google.calendar.event.create`                          | Create a new event on a calendar owned by the connected account.                              | medium     | reversible                          | per-action approval                      | `calendar`             |
| `google.calendar.event.modify`                          | Modify time, location, description, or self-only attendee on an event with attendees `= {self}`. | medium  | reversible                          | per-action approval                      | `calendar`             |
| `google.calendar.event.modify.shared`                   | Modify an event with any non-Wasif attendee. Externally visible.                              | **high**   | reversible-but-visible              | **fresh per-action approval**            | `calendar`             |
| `google.calendar.event.delete`                          | Delete a calendar event; cancellation notices may dispatch.                                   | **high**   | irreversible                        | **fresh per-action approval**            | `calendar`             |
| `google.drive.file.create`                              | Create a new Drive file owned by the connected account.                                       | medium     | reversible                          | per-action approval                      | `drive`                |
| `google.drive.file.update-content`                      | Replace or append file content; prior revision recoverable.                                   | medium     | reversible (revision history)       | per-action approval                      | `drive`                |
| `google.drive.file.rename`                              | Change a file's name.                                                                         | medium     | reversible                          | per-action approval                      | `drive`                |
| `google.drive.file.move`                                | Move a file between folders.                                                                  | medium     | reversible                          | per-action approval                      | `drive`                |
| `google.drive.file.delete`                              | Trash a Drive file (Drive trash is not a durable recovery surface).                           | **high**   | irreversible (trash)                | **fresh per-action approval**            | `drive`                |
| `google.drive.permission.modify`                        | ACL edit, role change, or share-link creation. **Sole external-sharing surface.**             | **high**   | irreversible-in-practice            | **fresh per-action approval**            | `drive`                |
| `google.docs.document.modify`                           | Edit a Doc; revision history allows rollback.                                                 | medium     | reversible (revision history)       | per-action approval                      | `documents`            |
| `google.contacts.contact.create`                        | Create a new contact.                                                                         | low        | reversible                          | per-action approval                      | `contacts`             |
| `google.contacts.contact.modify`                        | Edit an existing contact's fields.                                                            | medium     | reversible                          | per-action approval                      | `contacts`             |
| `google.contacts.contact.delete`                        | Permanent delete of a contact record.                                                         | **high**   | irreversible                        | **fresh per-action approval**            | `contacts`             |

**Calendar `event.modify` attendee-tier escalation.** The shared-
tier escalation runs over **both** the proposed post-modify
attendee set **and** the event's current attendee set. A modify on
an event that currently has external attendees escalates to
`google.calendar.event.modify.shared` even when the proposed
attendee set is empty or self-only — the external participants are
still notified of the change (cancellation, time shift, attendee
removal). The `classifyCalendarModifyAction` helper inspects only
the post-set; the service composes the OR at the call site in
`prepareCalendarEventModify` before the risk classification is
finalised. A medium-class send-out of a shared modify is a safety
incident — see
[`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
§3 and root [`CLAUDE.md`](../../CLAUDE.md) §10.

**Action classes not in this catalogue remain unauthorized.** In
particular: HTML / attachment / CC / BCC / threaded Gmail send
(deferral preserved from ADR-0006 §7), Gmail filters / forwarding /
vacation responder, calendar default-visibility / sharing-defaults,
Drive sharing-defaults, shared-drive surfaces, and every other
Google account-settings surface remain root
[`CLAUDE.md`](../../CLAUDE.md) §12-blocked.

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

## 10. Mutation surfaces (authorized under ADR-0009)

The full per-action catalogue lives in §5 above. The summary risk
table below recaps ADR-0009 §2 for quick reference; the canonical
catalogue with reversibility and approval-policy columns is the §5
table.

| Surface  | Authorized action classes                                                                                                                                                                                                  | Approval posture                                                                                  |
|----------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------|
| Gmail    | `draft.create`, `message.modify-labels`, `message.trash`, `message.delete`, `send.prepare`, `send.execute`                                                                                                                | All approval-gated. `message.delete` and `send.execute` require **fresh** approval.               |
| Calendar | `event.create`, `event.modify` (self-only), `event.modify.shared` (any non-Wasif attendee), `event.delete`                                                                                                                | All approval-gated. `event.modify.shared` and `event.delete` require **fresh** approval.          |
| Drive    | `file.create`, `file.update-content`, `file.rename`, `file.move`, `file.delete`, `permission.modify`                                                                                                                       | All approval-gated. `file.delete` and `permission.modify` require **fresh** approval. `permission.modify` is the sole external-sharing surface. |
| Docs     | `document.modify`                                                                                                                                                                                                          | Approval-gated. Reversible via Google's revision history.                                         |
| Contacts | `contact.create`, `contact.modify`, `contact.delete`                                                                                                                                                                       | All approval-gated. `contact.delete` requires **fresh** approval.                                 |

Mirrored in:

- [`../agents/task-execution.md`](../agents/task-execution.md) §4 —
  authorized action classes the Task Execution agent may invoke.
- [`../agents/identity-permissioning-security.md`](../agents/identity-permissioning-security.md)
  §3 — scope allowlist enforcement, forbidden-scope detection, and
  fresh-approval enforcement.
- [`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
  §3 — risk catalogue.
- [`../security/audit-logging.md`](../security/audit-logging.md) —
  five-event audit chain and per-action required-fields table.

## 11. Open questions

- **Google Maps / location.** Not authorized today. Location
  history is Sensitive-class and the API surfaces (Timeline,
  Geolocation, Maps Places) have distinct consent models. A
  separate ADR is required before any work begins. ADR-0009 §1
  preserves this deferral.
- **Background ingestion.** Both snippet reads and the ADR-0009
  mutation set are pull-only and interactive. Polling / push
  notifications wait on the background-execution runtime ADR
  ([ADR-0001](../adr/0001-decisions-deferred.md) item #7). ADR-0009
  explicitly does **not** unblock auto-running background workers
  for any Google surface (root [`CLAUDE.md`](../../CLAUDE.md) §12).
- **Multi-account.** Single Google account is assumed. Multi-
  account requires identity-model work. Preserved by ADR-0009.
- **Shared drives.** `drive` here covers My Drive only; shared-drive
  semantics are a separate posture and remain out of scope per
  ADR-0009 §1.
- **HTML / attachments / CC / BCC / threaded Gmail send.** Deferred
  from ADR-0006 §7; ADR-0009 does not lift this. A future ADR may.
