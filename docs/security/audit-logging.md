# Audit Logging

## 1. Contract

The audit log is an **append-only, queryable, durable** record of:

- Every external action Waz takes on Wasif's behalf.
- Every approval decision (granted, denied, expired).
- Every credential access and rotation event.
- Every revocation and its propagation.
- Every write to the **Sensitive** memory class.
- Every notification sent to Wasif.
- Every workflow start, step transition, and termination.
- Every authorization decision (allow / deny / require-approval).
- Every anomaly the security agent flags.

If any of the above happens and is not logged, that is a **critical
bug**.

## 2. What an entry contains

At minimum:

- Stable entry id.
- Timestamp (ingest-time and event-time when they differ).
- Actor (agent name / agent instance / workflow id).
- Caller chain when one agent is acting at another's request.
- Action class and risk classification.
- Target (system, integration, resource id — never raw payload of
  secrets).
- Inputs (with sensitive fields referenced, not embedded).
- Outcome (success / failure / partial / denied / timed-out).
- Approval reference, if any.
- Reversibility class of the action.
- Source signal that triggered the workflow.

## 3. What an entry never contains

- Raw credentials, tokens, refresh tokens, private keys, passwords.
- Full payloads of sensitive personal data (link by reference into
  the sensitive memory store; do not duplicate into the log).
- LLM prompts or completions that would re-leak sensitive data; if
  needed for forensics, store a redacted version.

## 4. Properties

- **Append-only.** Updates and deletes against the log are themselves
  audit events and require explicit, scoped capability.
- **Durable.** Loss of audit-log availability blocks dependent
  actions; it does not allow them through.
- **Tamper-evident.** Implementation should make undetected mutation
  impractical (specifics decided in an ADR once the storage tier is
  chosen).
- **Queryable.** Wasif can answer "what has Waz done on my behalf?"
  exhaustively at any time.

## 5. Failure mode

When the audit-log write path is unavailable:

- All **medium-** and **high-risk** actions block until it returns.
- **Low-risk** actions may queue, depending on policy, but only if
  the queue itself is durable and the resulting entries are written
  before any side effect becomes externally visible.
- Notifications about the outage are themselves audit events; the
  outage notification path is the highest-priority alert channel.

## 6. Anti-patterns (forbidden)

- "Best-effort" audit writes that proceed without acknowledgment.
- Logging the audit log to itself in a way that risks loops.
- Sampling audit events for high-volume action classes.
- Mutating past entries to "correct" them; corrections are new
  entries that reference the original.

## 7. Open questions

- Storage tier (local, cloud, hybrid). ADR required.
- Retention window for audit (typically long; specifics by ADR).
- Tamper-evidence mechanism (hash chain, signed entries, external
  notarization).
- Inspection surface for Wasif (CLI, app, web).
