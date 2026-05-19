# ADR-0009 — Google comprehensive mutation scopes

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Labeeb

## Context

[ADR-0004](./0004-google-oauth-foundation.md) authorized Google for
**read-only** surfaces (Gmail, Calendar, Drive metadata, Docs,
Contacts) and explicitly forbade `gmail.send`, `gmail.modify`,
`drive.file`, `calendar` (write), and any other mutation scope.
[ADR-0006](./0006-gmail-send-authorized.md) lifted exactly one of
those — `gmail.send` — under a per-action, fresh-approval gate, and
established the principle that **the approval payload shows the
actual content the operator is about to commit** (ADR-0006 §3).

The product aspiration in the root [`CLAUDE.md` §1](../../CLAUDE.md)
is a "persistent, multi-agent personal AI operating system" that can
actually take action on Labeeb's behalf. The narrow surfaces in
ADR-0004 and ADR-0006 do not get us there: Labz can read Labeeb's
inbox, calendar, drive, docs, and contacts, and it can send a single
plain-text email — but it cannot reply with a label change, cannot
create or move a calendar event, cannot edit a Doc, cannot rename or
delete a file, cannot update a contact. Every other useful surface
sits behind §12 of the root `CLAUDE.md`.

The live state today reinforces the need: Labeeb's existing
`GOOGLE_REFRESH_TOKEN` in his local `.env` was minted against the
wider scope set (`gmail.modify`, full `calendar`, full `drive`) before
this ADR was written. At bootstrap that token is **rejected** by
`OAuthScopeWidenedError` in
[`apps/backend/src/providers/google/scopes.ts`](../../apps/backend/src/providers/google/scopes.ts).
That rejection is §5.1 of the root `CLAUDE.md` working as intended —
the allowlist does not silently widen — and it is the live finding
that motivated this ADR. The fix is not to relax the allowlist
quietly; the fix is to record the wider authorization here and let
the allowlist accept it on the next deploy.

This ADR proposes the full mutation posture for Google. It does
**not** unblock background polling, push notifications, scheduled
sends, multi-account, domain-wide delegation, or any non-Google
mutation surface. Each mutating action class still routes through
the approval gate at
[`apps/backend/src/services/approvals.ts`](../../apps/backend/src/services/approvals.ts);
high-risk classes require a **fresh** approval per call, as ADR-0006
§2 already established for `google.gmail.send.execute`.

## Decision

### 1. Authorized scope set

Exactly the following scopes are authorized. Nothing else. Scope
expansion beyond this list still requires a new ADR.

| Surface  | Scope                                                | Notes                                                        |
|----------|------------------------------------------------------|--------------------------------------------------------------|
| Identity | `openid email profile`                               | Unchanged from ADR-0004 §1.                                  |
| Gmail    | `https://www.googleapis.com/auth/gmail.modify`       | Subsumes `gmail.readonly`, `gmail.send`, `gmail.compose`, `gmail.labels`. |
| Calendar | `https://www.googleapis.com/auth/calendar`           | Full read/write/delete on all calendars and ACLs.            |
| Drive    | `https://www.googleapis.com/auth/drive`              | Full read/write/delete on all files visible to the account.  |
| Docs     | `https://www.googleapis.com/auth/documents`          | Full read/write on Docs documents.                           |
| Contacts | `https://www.googleapis.com/auth/contacts`           | Full read/write on Contacts.                                 |

**Still forbidden** (must remain in `FORBIDDEN_SCOPE_FRAGMENTS` or
equivalent):

- Workspace admin scopes (`admin.directory.*`, `admin.reports.*`,
  `admin.datatransfer.*`, etc.).
- Domain-wide delegation of any kind.
- Gmail push notification subscriptions (`gmail.metadata`, Pub/Sub
  watch endpoints).
- Shared drives (`drive` here covers "My Drive"; shared-drive
  semantics are a separate posture and remain out of scope).
- `drive.scripts` and any Apps Script execution scope.
- Gmail filters, forwarding addresses, vacation responder, and any
  other Gmail settings surface.
- Google Maps and the location-history APIs (deferred from
  ADR-0004 §2; this ADR does not lift that deferral).

### 2. Action-class catalogue

Each mutating action class routes through
[`docs/risk-model/approval-gates.md`](../risk-model/approval-gates.md)
and is classified per
[`docs/risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md).

| Action class                                                    | Risk   | Reversibility                       | Fresh approval | Description                                                                 |
|-----------------------------------------------------------------|--------|-------------------------------------|----------------|-----------------------------------------------------------------------------|
| `google.gmail.draft.create`                                     | medium | reversible                          | no             | Create a draft in the connected mailbox; never auto-sent.                   |
| `google.gmail.message.modify-labels`                            | medium | reversible                          | no             | Add or remove labels on an existing message.                                |
| `google.gmail.message.trash`                                    | medium | reversible (30-day Gmail trash)     | no             | Move a message to Gmail trash; recoverable within Gmail's retention window. |
| `google.gmail.message.delete`                                   | **high**   | irreversible                    | **yes**        | Permanent delete, bypassing trash.                                          |
| `google.gmail.send.execute`                                     | **high**   | irreversible                    | **yes**        | Unchanged from ADR-0006. Coexists under `gmail.modify` but classification does not change. |
| `google.calendar.event.create`                                  | medium | reversible                          | no             | Create a new event on a calendar owned by the connected account.            |
| `google.calendar.event.modify` (attendees = {self})             | medium | reversible                          | no             | Modify time, location, description, or self-only attendee on an event.      |
| `google.calendar.event.modify` (any non-Labeeb attendee)         | **high**   | reversible-but-visible          | **yes**        | Any modify that touches an event with attendees other than Labeeb. External invitees see the edit; that is the reason for the tier split. |
| `google.calendar.event.delete`                                  | **high**   | irreversible                    | **yes**        | Permanent delete; cancellation notices may go out.                          |
| `google.drive.file.create`                                      | medium | reversible                          | no             | Create a new Drive file owned by the connected account.                     |
| `google.drive.file.update-content`                              | medium | reversible (revision history)       | no             | Replace or append file content; prior revision recoverable.                 |
| `google.drive.file.rename`                                      | medium | reversible                          | no             | Change a file's name.                                                       |
| `google.drive.file.move`                                        | medium | reversible                          | no             | Move a file between folders.                                                |
| `google.drive.file.delete`                                      | **high**   | irreversible (trash)            | **yes**        | Trash a Drive file. Drive trash is not a durable recovery surface for files.|
| `google.drive.permission.modify`                                | **high**   | irreversible-in-practice        | **yes**        | Any ACL edit, role change, or share-link creation. **Lone class that touches data-sharing externally.** |
| `google.docs.document.modify`                                   | medium | reversible (revision history)       | no             | Edit a Doc; revision history allows rollback.                               |
| `google.contacts.contact.create`                                | low    | reversible                          | no             | Create a new contact.                                                       |
| `google.contacts.contact.modify`                                | medium | reversible                          | no             | Edit an existing contact's fields.                                          |
| `google.contacts.contact.delete`                                | **high**   | irreversible                    | **yes**        | Permanent delete of a contact record.                                       |

The pre-existing `google.gmail.send.prepare` (medium-risk, local
draft assembly only, no Google call) from ADR-0006 §2 is unchanged
and still gates `google.gmail.send.execute`.

### 3. Approval-gate posture

Every action class above (med- and high-risk alike) runs through
[`apps/backend/src/services/approvals.ts:create()`](../../apps/backend/src/services/approvals.ts).
The route returns HTTP `409 approval_required` with the approval id;
the action executes only after `decide("grant")`. Every entry marked
"fresh approval: yes" sets `requiresFreshApproval: true` in the
permissions catalog, mirroring the precedent set by
`google.gmail.send.execute` in ADR-0006 §2.

The approval payload **shows the real mutation preview**. This is
ADR-0006 §3 generalized to every mutating action class in this ADR:

- Sends and drafts — full `From`, `To`, `Subject`, body.
- Calendar create / modify — before/after rendering of the event
  fields (title, start, end, location, description, attendee list).
- Calendar delete — full event summary plus attendee list, with an
  explicit warning when a cancellation notice will be dispatched.
- Drive create / update-content — file name, parent path, mime type,
  size; for content updates, a preview of the new content (truncated
  for binaries).
- Drive rename / move — old → new path.
- Drive delete — full path, owner, size.
- Drive permission modify — full ACL diff: principals added,
  principals removed, role changes, link-sharing state changes.
- Docs modify — structural change summary (paragraphs added /
  removed / modified) plus a rendered diff in the approval card.
- Contacts create / modify / delete — the contact record itself
  before and after.

Standing approvals are forbidden for any class flagged "fresh
approval: yes". Approvals for med-risk classes may be standing if and
only if Labeeb issues a time-bounded, scope-bounded standing approval
per root [`CLAUDE.md` §5.2](../../CLAUDE.md) and §5.4. This ADR does
not pre-grant any standing approval.

### 4. §12 lift table

This ADR explicitly lifts a subset of root [`CLAUDE.md` §12](../../CLAUDE.md)
prohibitions, **only for the action classes named**, and only under
the approval-gate posture in §3 above. Items not listed remain
§12-blocked.

| Root `CLAUDE.md` §12 item                                            | Status under ADR-0009                                                                                                                                                                          |
|----------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Sending email                                                        | Already lifted by [ADR-0006](./0006-gmail-send-authorized.md) for `google.gmail.send.execute`. ADR-0009 leaves this unchanged.                                                                  |
| Deleting email                                                       | Lifted for `google.gmail.message.trash` (medium, reversible, no fresh approval) and `google.gmail.message.delete` (high, irreversible, fresh approval).                                         |
| Deleting files                                                       | Lifted for `google.drive.file.delete` (high, irreversible, fresh approval).                                                                                                                    |
| Deleting calendar events                                             | Lifted for `google.calendar.event.delete` (high, irreversible, fresh approval).                                                                                                                |
| Modifying calendar commitments                                       | Lifted for `google.calendar.event.modify`, with the attendee-tier split in §2: self-only modifications are medium; any modification on an event with non-Labeeb attendees is high + fresh.       |
| Sharing personal information with any external service               | Lifted **only** for `google.drive.permission.modify` (high + fresh). No other action class in this ADR shares data with external parties. ACL changes are the sole authorized sharing surface. |
| Posting publicly or replying publicly on any platform                | **Not lifted.** §12-blocked.                                                                                                                                                                   |
| Applying to jobs                                                     | **Not lifted.** §12-blocked.                                                                                                                                                                   |
| Changing any account settings on any connected service               | **Not lifted.** Gmail filters, forwarding, vacation responder, calendar default visibility, Drive sharing defaults — all remain §12-blocked.                                                   |
| Making purchases or financial commitments                            | **Not lifted.** §12-blocked.                                                                                                                                                                   |
| Storing credentials, tokens, or secrets in the repository            | **Not lifted.** Unchanged from ADR-0004 §4.                                                                                                                                                    |
| Auto-running background workers that take external actions           | **Not lifted.** Every mutation in this ADR is interactive and approval-gated.                                                                                                                  |
| Reading highly private data (health/biometric, location, full inbox) | **Not lifted** beyond what the scopes in §1 already grant. `gmail.modify` allows full inbox **content** read — which Google bundles with the modify scope — but no other "highly private" class is opened. |

### 5. Audit-log discipline

This ADR extends [ADR-0004 §9](./0004-google-oauth-foundation.md) and
[ADR-0006 §6](./0006-gmail-send-authorized.md) to every mutating
action class in §2. Each mutation emits a five-event chain:

```
<action_class>.prepare           (attempt, validation outcome)
labz.approvals.issued             (approval id, action class, target)
labz.approvals.granted | denied   (approver identity, timestamp)
<action_class>.execute           (attempt)
<action_class>.execute           (outcome: success / failure, provider id)
```

The discipline from
[`docs/security/audit-logging.md`](../security/audit-logging.md)
holds: **bodies, attendee email addresses, full file contents,
contact PII, and Docs/Calendar diff text are never persisted to the
audit log.** For mutation classes that change content:

- Gmail send / draft — record length, recipient address, subject line
  (continuing ADR-0006 §6); never the body.
- Calendar modify — record a structural change summary (e.g., "title
  changed; description changed; attendees unchanged") and a SHA-256
  content hash over the canonicalized event payload, before and
  after. No diff text.
- Docs modify — record a structural summary ("1 paragraph added, 1
  removed, 2 modified") and the before/after content hash. No diff
  text.
- Drive update-content — record size, mime type, and a content hash
  before and after. No bytes.
- Drive permission modify — record the structural diff (counts of
  principals added, removed, role-changed; link-sharing state
  transitions). Principal email addresses are recorded **only** for
  ACL grants, because the ACL is the externally-visible record
  anyway; principals removed are recorded by their internal opaque id
  if Google supplies one, otherwise by hash.
- Deletes — record full path / target identifier, size, and a final
  content hash; this is the only place the audit log preserves a
  "what existed before deletion" fingerprint, because the operation
  is irreversible.

The full mutation preview lives in the approval payload (per §3) and
in the ephemeral approval UI only. Once an approval is granted or
denied, the preview is dropped; the audit log keeps the summary
above.

### 6. Token storage and bootstrap

Unchanged from [ADR-0004 §4–§5](./0004-google-oauth-foundation.md).
The foundation-slice file-based store (`data/google-tokens.json`,
mode `0600`, gitignored) remains acceptable on Labeeb's laptop only.
The secrets-backend ADR ([ADR-0001](./0001-decisions-deferred.md)
item #6) remains a hard release blocker for any non-local
environment. The `GOOGLE_REFRESH_TOKEN` env-var bootstrap path from
ADR-0004 §5 continues to work; once this ADR is `Accepted` and the
allowlist in
[`apps/backend/src/providers/google/scopes.ts`](../../apps/backend/src/providers/google/scopes.ts)
is updated to match §1, the wider-scoped refresh token already in
Labeeb's `.env` will be accepted by the scope check at bootstrap.

### 7. Current state recorded

At the time this ADR is drafted, Labeeb's local `.env` contains a
refresh token minted against `gmail.modify`, full `calendar`, and
full `drive`. Bootstrap rejects it with `OAuthScopeWidenedError`.
That rejection is the safety property in root
[`CLAUDE.md` §5.1](../../CLAUDE.md) working correctly — the allowlist
must not silently widen, and an over-scoped token is treated as a
configuration error to surface, not a license to broaden. This ADR
is the vehicle by which the wider scope set is authorized; the
allowlist update is a downstream code change that landing this ADR
unblocks.

## Consequences

### What this unblocks

- Drafting, label-editing, trashing, and (high-risk, fresh-approval)
  permanent-deleting Gmail messages.
- Creating, modifying, and (fresh-approval) deleting calendar events,
  with the self-only / external-attendee tier split enforced.
- Creating, updating, renaming, moving, and (fresh-approval)
  deleting Drive files; (fresh-approval) modifying Drive permissions
  and share links.
- Modifying Docs documents, with revision-history as the rollback
  surface.
- Creating, modifying, and (fresh-approval) deleting Contacts.
- The wider-scoped refresh token already in Labeeb's `.env` becomes
  acceptable to the bootstrap allowlist (per §7).
- A coherent approval-gate UX exercise: every mutation surface
  follows the same `prepare → approval → execute` shape, with the
  preview discipline from ADR-0006 §3 generalized.

### What this does not unblock

- Domain-wide delegation or any Workspace admin scope.
- Shared drives. `drive` here covers "My Drive" only; shared-drive
  semantics are a separate posture.
- Gmail push notifications, Pub/Sub watch subscriptions, or any
  background polling of any Google surface. Every mutation in this
  ADR is interactive and approval-gated.
- Batch or scheduled mutations of any kind. Auto-running background
  workers that take external actions remain root
  [`CLAUDE.md` §12](../../CLAUDE.md)-blocked.
- Multi-account support. One Google account per Labz instance is
  still the model.
- Google Maps and the location-history APIs. ADR-0004 §2's deferral
  is preserved.
- Sending email on behalf of any account other than the connected
  one. ADR-0006 §4 is preserved.
- HTML email bodies, attachments, CC / BCC, and threaded replies on
  Gmail send. ADR-0006 §7 is preserved. A future ADR may lift these;
  this ADR does not.
- Any non-Google mutation surface.

### Downsides accepted

- The token now in scope is materially more powerful than the
  ADR-0004 token. A single compromise of the local token file gives
  read/write/delete access across Gmail, Calendar, Drive, Docs, and
  Contacts. Mitigation: §3 forces every mutation through an
  interactive, content-preview approval; §5 keeps the audit log
  legible without leaking content; the secrets-backend ADR remains a
  release blocker before this token leaves the laptop.
- The Drive permission-modify class is a sharing-with-external-
  parties surface. We are accepting that sharing exists, gated by a
  fresh approval that shows the full ACL diff. We are **not**
  accepting silent share-link creation; every ACL change is a
  classified action, audited, and reviewable.
- The attendee-tier split on calendar modify adds classification
  logic that has to be right. Misclassifying an event-with-external-
  attendees as self-only would let a medium-risk path drive a
  visible-to-others change. Risk-classification logic gets
  exhaustive tests per root [`CLAUDE.md` §10](../../CLAUDE.md).
- The audit log stores content hashes and structural summaries for
  Docs / Calendar / Drive mutations rather than diff text. That is
  enough to prove "something changed at time T" but is not enough
  to fully reconstruct the change from the audit log alone. The
  approval payload + the provider's own revision history are the
  reconstruction path. This is a deliberate retention / privacy
  tradeoff aligned with
  [`docs/security/audit-logging.md`](../security/audit-logging.md).

### Supersession-in-part of ADR-0006

[ADR-0006](./0006-gmail-send-authorized.md) §1's scope-table line
authorizing `gmail.send` is **superseded in part** by §1 of this
ADR: `gmail.send` collapses into `gmail.modify`, which subsumes it
on Google's side. The rest of ADR-0006 — the action classes
`google.gmail.send.prepare` and `google.gmail.send.execute`, the
two-stage flow, the sender pinning to the connected account, the
audit-event chain, the bounded-blast-radius constraints in §7, the
local rate limit in §8 — remains in force. ADR-0006 keeps status
`Accepted`; its precedent value (especially §3 on approval-payload
content) is *generalized* by this ADR rather than retired.

### Docs updated as part of this ADR

This step records the decision only. The following downstream files
will be updated by subsequent steps once this ADR is `Accepted`; do
not treat any of these as edited by this ADR:

- [`apps/backend/src/providers/google/scopes.ts`](../../apps/backend/src/providers/google/scopes.ts)
  — replace `GOOGLE_REQUESTED_SCOPES` with the §1 set; trim
  `FORBIDDEN_SCOPE_FRAGMENTS` so it forbids only the §1 "still
  forbidden" list.
- [`apps/backend/src/services/permissions.ts`](../../apps/backend/src/services/permissions.ts)
  — add the §2 action descriptors with risk class, reversibility,
  and `requiresFreshApproval` flags.
- [`apps/backend/src/services/google/index.ts`](../../apps/backend/src/services/google/index.ts)
  — add the mutation surfaces (draft, label, trash/delete, calendar
  CRUD, drive CRUD + permission, docs modify, contacts CRUD).
- [`apps/backend/src/routes/google.ts`](../../apps/backend/src/routes/google.ts)
  — add the routes that each call `approvals.create()` then execute
  on grant.
- [`apps/backend/src/providers/google/surfaces.ts`](../../apps/backend/src/providers/google/surfaces.ts)
  — add per-surface clients for the mutation endpoints.
- [`packages/contracts/src/`](../../packages/contracts/src/) — add
  the request / response / approval-payload contract types for the
  new routes.
- [`apps/frontend/src/`](../../apps/frontend/src/) — approval cards
  for each mutation class, rendering the previews described in §3.
- [`docs/risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
  — add the §2 action classes to the catalogue.
- [`docs/integrations/google.md`](../integrations/google.md) — add
  every mutation surface with scope, action class, risk, and
  approval posture; mark the integration's authorized-scope set
  to the §1 list.
- [`docs/security/audit-logging.md`](../security/audit-logging.md)
  — extend the audit-record discipline to cover the content-hash /
  structural-summary rules in §5.
- [`docs/agents/task-execution.md`](../agents/task-execution.md) —
  list the new action classes the Task Execution agent may invoke.
- [`docs/agents/identity-permissioning.md`](../agents/identity-permissioning.md)
  — record the wider Google scope set and the fresh-approval
  enforcement for high-risk classes.
- [`.env.example`](../../.env.example) — note that
  `GOOGLE_REFRESH_TOKEN`, if pre-minted, must now carry the §1
  scope set; the bootstrap allowlist enforces this.

## Alternatives considered

- **Many narrow ADRs (one per write surface), following the
  ADR-0006 precedent.** Rejected: ADR-0006 is the right shape for
  one surface (Gmail send) because that surface has unique
  constraints (sender pinning, single-recipient, plain-text only,
  bounded blast radius) that deserved their own discussion.
  Replicating that posture for ~18 action classes — drafts, labels,
  trash, hard-delete, calendar create/modify/delete, drive CRUD,
  drive permissions, docs modify, contacts CRUD — would fragment a
  single coherent decision (approval-gate posture, audit discipline,
  scope-set rationale) into eighteen partly-redundant documents.
  The action-class table in §2 preserves the per-surface
  granularity (risk, reversibility, fresh-approval flag) without
  the document fragmentation.
- **Stay read-only and route writes through user actions in
  third-party UIs.** Rejected: this defeats the operating-system
  aspiration in root [`CLAUDE.md` §1](../../CLAUDE.md). If Labz can
  only suggest, the approval-gate machinery is a UI affordance, not
  an actual action surface. Recorded for posterity in case a future
  decision retreats this far.
- **Use Workspace domain-wide delegation.** Rejected: Labz is a
  single-user system per
  [ADR-0007](./0007-labeeb-first-identity.md). DWD is a Workspace
  admin construct designed for service accounts acting across a
  domain; using it would massively widen the threat model (any
  user in the domain becomes impersonatable by Labz) with zero
  benefit. The user-consent OAuth flow from ADR-0004 §6 stays.
- **Audit-log the full diff bodies for Docs / Calendar / Drive
  modifies.** Rejected for the reason in §5: the audit-log
  discipline in
  [`docs/security/audit-logging.md`](../security/audit-logging.md)
  is "records action class, target, result count — never raw
  payloads". Storing diff bodies inverts that discipline. The
  content-hash + structural-summary compromise preserves
  audit-log utility ("something changed at time T; here is its
  fingerprint") without turning the audit log into a second copy
  of the user's Gmail / Calendar / Drive content.
- **Defer the over-scoped-bootstrap-token finding to a separate
  note.** Rejected: it is the live state of the repository today,
  it is the reason this ADR exists in its current form, and the
  ADR is the right vehicle to record it. Filing it elsewhere
  would split context that future readers need together.

## Open follow-ups

- Accept this ADR (Labeeb's explicit decision; status remains
  `Proposed` until then).
- Land the downstream doc and code updates listed under "Docs
  updated as part of this ADR" — each gated by the usual
  `/plan` → `/implement` → `/validate` → `/review` loop, with
  `security-privacy-engineer` mandatory on the diffs that touch
  scopes, approvals, or the audit log.
- Future ADR for HTML / attachments / CC / BCC / threading on
  Gmail send (preserved deferral from ADR-0006 §7).
- Future ADR for shared drives if/when needed.
- Background-execution runtime ADR remains blocking before any
  scheduled Google mutation.
- Secrets-backend ADR ([ADR-0001](./0001-decisions-deferred.md)
  item #6) remains blocking before this token leaves the laptop —
  more urgent than under ADR-0004 because the token is now
  materially more powerful.
