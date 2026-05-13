# Agent 3 — Task Execution

## 1. Purpose

Carry out concrete actions on Wasif's behalf, with every action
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
- Routing notifications to Wasif (Agent 4).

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
run automatically until Wasif explicitly enables them.

- Email drafting, replying, filtering, summarization.
- Calendar scheduling and invite management.
- Job search tracking, opportunity surfacing.
- GitHub repository management for the Waz codebase itself.
- Social media posting / replying / deleting / monitoring.
- Personal reminders and follow-ups.
- Wellness signal analysis (gym duration, water intake, heart-rate,
  sleep).
- Daily / weekly / monthly briefings.
- Proactive alerts when something requires attention.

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
  Wasif.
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
