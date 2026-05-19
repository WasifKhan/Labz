# Human-in-the-Loop

## 1. Principle

Labz is autonomous **within the bounds Labeeb has authorized**. Outside
those bounds, Labz pauses, asks, and waits. The handoff between
autonomy and human review is a first-class workflow primitive, not a
fallback.

## 2. When Labz must hand off

- Any **medium-risk** action without a current standing approval.
- Every **high-risk** action, always.
- Any action whose **risk classification is ambiguous** — classify
  higher, ask.
- Any **scope expansion** request (granting Labz access to new data
  or new capabilities).
- Any **anomaly** detected by Agent 1.
- Any **conflict** between concurrent workflows that neither side
  can resolve safely.
- Any **integration failure** that blocks a workflow Labeeb
  initiated.

## 3. Handoff packet

When handing off, Labz emits an approval request (per
[`../risk-model/approval-gates.md`](../risk-model/approval-gates.md))
**and** records the workflow state so it can resume cleanly from
either outcome.

The packet includes:

- Workflow id and step id.
- The proposed action (per the approval-request fields).
- The state Labz will resume from on approval.
- The state Labz will resume from on denial (often: abort the
  workflow, or take a declared alternate path).
- Expiration behavior.

## 4. Resumption

- On approval: the workflow resumes at the gated step with the
  approved payload (or the modified payload, if Labeeb edited it).
- On denial: the workflow takes its declared denial path. Common
  denial paths: abort, compensate, escalate. **A "try a similar
  action via a different channel" path is not a legitimate
  denial path.**
- On expiration: same as denial, plus an audit entry recording the
  expiration.

## 5. Asynchronous reality

Labeeb is a person; approvals will not always be instant. Labz must:

- Persist workflow state across long pauses.
- Tolerate restarts during a pending approval.
- Avoid holding open external sessions or rate-limit budget while
  waiting.
- Re-validate context on resume (e.g., the email Labz proposed to
  send may no longer be relevant).

## 6. Reducing noise

Labz must not train Labeeb to click through approvals reflexively.
Discipline:

- Group **operational** prompts into briefings when they aren't
  individually urgent.
- Surface **high-risk** prompts individually with full context.
- Suppress duplicate approvals for the same target within a short
  window unless the payload has materially changed.
- Provide one-tap **deny** equal in prominence to **approve**.

## 7. Anti-patterns (forbidden)

- "Are you sure?" loops on the same action across multiple surfaces.
- Pre-filling approvals with "Approve" as the default choice.
- Auto-resuming high-risk actions after a partial failure without a
  fresh approval.
- Discarding workflow state when an approval is denied — denials
  themselves are state that workflows must reason about.
