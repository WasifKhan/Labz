# ADR-0006 — Gmail send (high-risk, per-action approval)

- **Status:** Accepted
- **Date:** 2026-05-13
- **Owner:** Labeeb
- **Superseded-in-part by:** [ADR-0009](./0009-google-comprehensive-mutation.md) §1 (scope table; `gmail.send` is now subsumed by `gmail.modify`). The ADR-0006 §3 approval-payload-shows-real-content principle remains canonical and is cited by ADR-0009 §3.

## Context

[ADR-0004](./0004-google-oauth-foundation.md) authorized Google for
**read-only** surfaces (Gmail, Calendar, Drive metadata, Docs,
Contacts) and explicitly forbade `gmail.send`, `gmail.modify`,
`drive.file`, `calendar` (write), and any other mutation scope.

Root [`CLAUDE.md` §12](../../CLAUDE.md) blocked "sending email,
messages, or any outbound communication" from being implemented
without explicit, in-writing authorization referencing §12.

This ADR is that authorization, scoped narrowly to **Gmail send**
from the connected Google account, under a **per-action approval
gate**. It does not unblock any other Gmail mutation surface
(`gmail.modify`, `gmail.compose` drafts, label changes, trash,
delete) and it does not unblock any other Google mutation surface.

## Decision

1. **One additional scope authorized:**

   | Surface | Scope                                                   | Action class                           |
   |---------|---------------------------------------------------------|----------------------------------------|
   | Gmail   | `https://www.googleapis.com/auth/gmail.send`            | `google.gmail.send.prepare` (med-risk) |
   |         |                                                         | `google.gmail.send.execute` (high-risk)|

   No other Gmail write scope is authorized. The
   `google.gmail.send` scope on Google's side is specifically
   limited to sending mail — it does not grant read access to the
   inbox, label management, or draft creation, and Google's consent
   screen labels it as such.

2. **Two-stage flow.** Every send takes the form:
   - **Prepare** — `POST /api/google/gmail/prepare-send` validates
     the recipient, subject, and body server-side, computes the
     RFC-822 preview, opens an approval request, and returns a
     `prepared` envelope plus an `approvalId`. Risk class:
     `medium` (local-only effect: a queued draft in process memory).
     A prepare call **never** touches Google.
   - **Send** — `POST /api/google/gmail/send` consumes a prepared
     draft id plus a granted approval id and calls Gmail
     `users.me.messages.send`. Risk class: `high`. Approval is
     **fresh per send** — standing approvals are not allowed (the
     permissions catalog enforces `requiresFreshApproval: true`).
     Approval is consumed at most once. Re-sending requires a new
     prepare + a new approval.

3. **Approval payload is the actual draft.** The approval surface
   shows: `From`, `To`, `Subject`, the full body, and an explicit
   "test mode" flag if the body is the validation fixture. The
   operator approves the **content they are about to send**, not
   an opaque action id.

4. **Sender is fixed to the connected account.** `From` is read
   from `/userinfo` at prepare time and pinned into the approval
   payload. A request body that supplies a `from` value is
   rejected. There is no impersonation surface.

5. **Recipient suggestions are read-only Gmail metadata.** The
   composer's autocomplete uses the existing
   `google.gmail.snippet.read` scope to surface unique sender
   addresses seen in the recent inbox. No additional Contacts
   scope is requested in this ADR. When `gmail.readonly` is not
   granted, the composer degrades to manual entry.

6. **Audit.** Five distinct audit events are produced per send:
   `google.gmail.send.prepare` (success/failure),
   `labz.approvals.issued`, `labz.approvals.granted` (or denied),
   `google.gmail.send.execute` (attempt), and the existing
   `google.gmail.send.execute` outcome record (success/failure
   with provider message id, never the body). The body is **never**
   written to the audit log; only its length, recipient address,
   and subject line are recorded.

7. **Bounded blast radius.** This slice supports plain-text
   single-recipient sends only. CC, BCC, attachments, HTML bodies,
   reply-in-thread, and Drive-attached files are out of scope and
   require their own follow-up ADR. The send endpoint hard-rejects
   any body field outside `{ to, subject, text }`.

8. **Local rate-limit.** The service rejects more than 10
   `prepare-send` calls per rolling 60 seconds from the local
   process. This is a safety floor, not a quota; Gmail's own
   limits remain authoritative.

## Consequences

What this unblocks:

- A working "send mail" surface on the home page for the connected
  Google account, gated by an explicit per-action approval.
- A live end-to-end exercise of the approval gate against a real
  external action (the first one in the codebase).

What this does **not** unblock (still requires its own ADR):

- `gmail.modify`, `gmail.compose`, `gmail.labels`, mailbox writes
  beyond send (delete, trash, move).
- HTML bodies, attachments, CC/BCC, reply threading.
- Sending on behalf of another Google account.
- Background / scheduled sends — every send is interactive and
  approval-gated in this slice.
- Calendar / Drive / Docs writes (separate future ADRs).

Downsides accepted:

- `gmail.send` scope is checked at consent time on Google's side;
  a user who already consented under ADR-0004's scope set must
  re-consent to mint a token that includes `gmail.send`. The
  status endpoint surfaces this as a `gmail-send` surface that is
  disabled until re-consent.
- The send endpoint is single-recipient and plain-text. Real
  product use will outgrow this — that is fine; widening it takes
  its own ADR.

Docs updated as part of this ADR:

- [`docs/integrations/google.md`](../integrations/google.md) — Gmail
  send surface added with action classes and risk read.
- [`apps/backend/src/providers/google/scopes.ts`](../../apps/backend/src/providers/google/scopes.ts) —
  `gmail.send` removed from the forbidden list and added to the
  requested-scope set.
- [`apps/backend/src/services/permissions.ts`](../../apps/backend/src/services/permissions.ts) —
  two new action descriptors.

## Open follow-ups

- A second ADR for the broader Gmail write surface (drafts,
  threading, attachments) once the foundation send has run end-to-
  end in practice.
- Approval-surface UX polish (per
  [`docs/risk-model/approval-gates.md`](../risk-model/approval-gates.md))
  — this slice exposes the approval id in the JSON response; the
  long-term surface is a dedicated card on the home page.
