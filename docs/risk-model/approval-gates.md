# Approval Gates

## 1. What an approval request contains

Every approval request issued by Agent 1 (on behalf of Agent 3 or
Agent 5) must include:

- **Action class** and **risk class**.
- **Target** (system, account, resource id) — never raw secrets.
- **Intent** — one human-readable sentence Labeeb can read at a
  glance.
- **Payload preview** — the substantive content Labz proposes to act
  with (e.g., the email body to send, the post text to publish).
- **Source context** — the inputs and signals that led to this
  proposal, with sensitive fields referenced rather than embedded.
- **Reversibility class** for the action.
- **Expected effect** — what changes externally if Labeeb approves.
- **Reads required** — what Labz will read to perform this action,
  if anything additional beyond what's already in the preview.
- **Workflow id and step id** for trace correlation.
- **Expiration time** — approvals are not open-ended; if Labeeb does
  not act, the request expires.

## 2. Approval lifecycle

1. **Issued** — created by Agent 1 on behalf of the requesting
   workflow.
2. **Routed** — delivered to Labeeb via the configured approval
   surface(s).
3. **Decided** — granted, denied, or modified (Labeeb may edit the
   proposed payload before granting).
4. **Recorded** — outcome appended to the audit log with timestamp
   and approver identity.
5. **Acted upon** — the workflow proceeds, or halts, or compensates
   per the decision.
6. **Expired** (terminal) — if untouched past expiration, the action
   does not execute. Re-requesting is a fresh approval.

## 3. Standing approvals

Allowed only for **medium-risk** action classes (never high-risk),
and only when:

- Labeeb explicitly grants the standing approval through Agent 1.
- The standing approval has a **scope** (which integrations, which
  resource types, which sub-classes of action).
- The standing approval has an **expiration**.
- The standing approval is **revocable** at any time, with immediate
  effect.
- The standing approval is **audit-logged** at grant, on each use,
  on revocation, and on expiration.

## 4. Modifications by the approver

When Labeeb edits a proposed payload before approving:

- The modification is recorded in the audit log alongside the
  original.
- The action executes against the modified payload.
- The original is retained for trace and recall purposes.

## 5. Denial handling

- Denial halts the workflow step. The workflow may have a
  declared denial behavior (abort, compensate, alternate path) —
  but **the same action against a different channel is not a
  legitimate alternate path**.
- Repeated denials of similar action classes within a window are an
  anomaly signal worth surfacing to Agent 1.

## 6. Approval surface

- The specific surface (mobile push, terminal prompt, dedicated app,
  email) is an open question; an ADR will fix it.
- Whatever the surface, it must show all required fields (§1) and
  must not require Labeeb to follow a link to learn what is being
  approved.
- The surface must support denial as a first-class action equal to
  approval (one tap / one keystroke). No dark patterns.

## 7. Anti-patterns (forbidden)

- Bundling multiple actions into a single approval prompt.
- Approving "future actions of this kind" outside the standing-approval
  framework.
- Showing a summary that omits the substantive payload.
- Allowing approvals to be cached, copied, or replayed across
  workflows.
- Hiding any field listed in §1.
