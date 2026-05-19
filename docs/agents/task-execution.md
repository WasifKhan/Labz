# Agent 3 — Task Execution

## 1. Purpose

Carry out concrete actions on Labeeb's behalf, with every action
risk-classified, permission-checked, audit-logged, and — where
appropriate — gated behind explicit approval.

## 2. Scope

**In scope**

- Drafting (no external send).
- Read-only analysis and summarization (low-risk).
- Local organization of operational state.
- Side-effecting calls to authorized external systems, mediated by
  Agent 1.
- Reversibility metadata: every action declares whether it can be
  undone, partially undone, or not at all.
- Retry behavior bounded by idempotency declarations.

**Out of scope**

- Choosing whether to act at all on a given signal (Agent 5 decides).
- Building or rewriting the personal model (Agent 2 owns memory
  writes).
- Routing notifications to Labeeb (Agent 4).

## 3. Responsibilities

- **Risk-classify every action** before execution, per
  [`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md).
- **Declare required scopes** to Agent 1 before requesting credentials.
- **Prefer drafts over sends.** When the user policy allows either,
  the default is to draft and request approval, not to send.
- **Idempotency.** Every action either is idempotent or carries a
  dedup key the agent honors on retry.
- **Reversibility metadata.** Every action declares its reversibility
  class. Irreversible actions are high-risk by default.
- **Bounded retries.** Failed actions retry only within their declared
  policy; high-risk actions do not auto-retry without fresh approval.
- **Per-action audit record.** Inputs, target, outputs, approval
  reference, reversibility, success/failure, error class.

## 4. Task domains (illustrative, not exhaustive)

These are the kinds of work Task Execution will eventually be asked
to do. None of them are implemented yet, and none are authorized to
run automatically until Labeeb explicitly enables them.

- Email drafting, replying, filtering, summarization.
- Calendar scheduling and invite management.
- Job search tracking, opportunity surfacing.
- GitHub repository management for the Labz codebase itself.
- Social media posting / replying / deleting / monitoring.
- Personal reminders and follow-ups.
- Wellness signal analysis (gym duration, water intake, heart-rate,
  sleep).
- Daily / weekly / monthly briefings.
- Proactive alerts when something requires attention.

### 4.1 Authorized external action classes

Each entry below is invokable by this agent only via Agent 1
(Identity / Permissioning / Security) — direct provider calls
outside that path are bugs (§3 above). Risk and approval posture
flow from
[`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md);
this list is enumeration, not new policy.

**Google (authorized by
[`../adr/0004-google-oauth-foundation.md`](../adr/0004-google-oauth-foundation.md),
[`../adr/0006-gmail-send-authorized.md`](../adr/0006-gmail-send-authorized.md),
and [`../adr/0009-google-comprehensive-mutation.md`](../adr/0009-google-comprehensive-mutation.md)).**
Full per-class catalogue with risk / reversibility / approval
columns is at
[`../integrations/google.md`](../integrations/google.md) §5.

- Identity + snippet reads: `google.identity.read`,
  `google.gmail.snippet.read`, `google.calendar.snippet.read`,
  `google.drive.snippet.read`, `google.docs.snippet.read`,
  `google.contacts.snippet.read`, `google.gmail.suggest.recipients`.
- OAuth lifecycle: `google.oauth.connect`, `google.oauth.callback`,
  `google.oauth.disconnect`.
- Gmail mutations (ADR-0006 + ADR-0009): `google.gmail.send.prepare`,
  `google.gmail.send.execute`, `google.gmail.draft.create`,
  `google.gmail.message.modify-labels`, `google.gmail.message.trash`,
  `google.gmail.message.delete`. **Per
  [`ADR-0030`](../adr/0030-gmail-attachments.md)**, the
  `gmail.send` (`send.prepare` + `send.execute`) and
  `gmail.draft.create` handlers may now carry user-supplied file
  attachments — the prepare-leg payload accepts `attachments?:
  string[]` of handle ids minted by `POST
  /api/google/gmail/attachment/upload`. The existing fresh-
  approval gate on `google.gmail.send.execute` and the existing
  approval gate on `google.gmail.draft.create` fire unchanged;
  the approval card additionally shows each attachment's
  `filename`, `contentType`, `size`, and `sha256Prefix` verbatim
  (ADR-0030 §3.3). The agent MUST refuse to invoke either action
  with attachments when `LABZ_GMAIL_ATTACHMENTS_LIVE=false` —
  both the upload endpoint and the `attachments` field return
  `403 attachments_not_authorized` in that posture, and the
  agent surfaces the refusal rather than retrying without the
  attachments. The new local-only action class
  `google.gmail.attachment.stage` (medium-risk, no approval
  gate) is **not** invokable by this agent on its own — handle
  minting is the upload endpoint's single-path responsibility
  (ADR-0030 §3.1 / §7a). **Server-synthesized attachments — the
  agent reaching for memory / calendar / drive / banking state
  and attaching the result directly — remain forbidden
  (ADR-0030 §7a).** Only bytes uploaded by Labeeb through the
  upload endpoint may be attached; future widening requires its
  own ADR.
- Calendar mutations (ADR-0009): `google.calendar.event.create`,
  `google.calendar.event.modify` (attendees `= {self}`),
  `google.calendar.event.modify.shared` (any non-Labeeb attendee),
  `google.calendar.event.delete`.
- Drive mutations (ADR-0009): `google.drive.file.create`,
  `google.drive.file.update-content`, `google.drive.file.rename`,
  `google.drive.file.move`, `google.drive.file.delete`,
  `google.drive.permission.modify`.
- Docs mutations (ADR-0009): `google.docs.document.modify`.
- Contacts mutations (ADR-0009): `google.contacts.contact.create`,
  `google.contacts.contact.modify`,
  `google.contacts.contact.delete`.

The classes marked **fresh** in the risk catalogue
(`google.gmail.message.delete`, `google.gmail.send.execute`,
`google.calendar.event.modify.shared`,
`google.calendar.event.delete`, `google.drive.file.delete`,
`google.drive.permission.modify`,
`google.contacts.contact.delete`) require a fresh per-action
approval before this agent calls `execute`. Standing approvals are
forbidden for those classes per ADR-0009 §3.

Any other external action class — including HTML / attachment /
CC / BCC / threaded Gmail send, Gmail filters / forwarding /
vacation responder, calendar default-visibility changes, shared
drives, Drive sharing defaults, and every non-Google mutation
surface — is **not** in this list and is therefore not invokable.
Expansion requires a new ADR.

## 5. Inputs

- A planned action from the Orchestration Agent, including: target
  system, intent, payload, required scopes, declared risk class,
  approval reference (if any), reversibility class.
- Read views from Agent 2 for context the action depends on.

## 6. Outputs and side effects

- The external action (if executed).
- A draft, queued and surfaced for approval (if not executed).
- An audit-log entry (always).
- An operational-memory update reflecting outcome.

## 7. Approval and audit obligations

- **Low-risk** actions: execute, audit, no approval required.
- **Medium-risk** actions: require approval unless covered by a
  current, scope-matching standing approval.
- **High-risk** actions: require fresh, explicit, per-action approval.
  No exceptions, no caching.
- Any action without a valid risk classification **does not execute**.

## 8. Failure modes

- **Action rejected at the approval gate.** Mark the workflow blocked
  with a reason; do not retry the same action against a different
  channel to "work around" the rejection.
- **Partial success.** Record the partial state; if the action's
  reversibility allows, offer compensation; if not, surface to
  Labeeb.
- **Third-party rate-limit or transient failure.** Apply the declared
  retry policy; never silently degrade an action's specification to
  "fit" what succeeded.
- **Scope insufficient.** Request the narrower-than-default scope
  expansion through Agent 1's explicit flow; never assume a broader
  scope.
- **Audit-log unavailable.** Do not execute.

## 9. Open questions

- Tool/function calling protocol shared with the LLM layer.
- Action dedup-key strategy across retries and restarts.
- How drafts are surfaced for approval (mobile, terminal, dedicated
  app). ADR required.
- Reversibility-class taxonomy beyond the three buckets defined here.
