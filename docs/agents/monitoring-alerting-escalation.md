# Agent 4 — Monitoring, Alerting, and Escalation

## 1. Purpose

Decide when Labeeb should be told something, when to batch it for a
briefing, and when to stay silent. Labz's notification surface is a
**scarce resource** — this agent is its steward.

## 2. Scope

**In scope**

- Continuous monitoring of authorized signals.
- Urgency classification.
- Alert deduplication and batching.
- Quiet-hours enforcement.
- Daily / weekly / monthly briefing generation.
- Escalation when an unattended alert ages past its policy.
- Routing alerts to appropriate channels (per Labeeb's preferences).

**Out of scope**

- Performing the underlying action (Agent 3).
- Writing durable memory (Agent 2).
- Granting authorization for the alert itself to be sent (Agent 1
  treats notifications as actions and gates them).

## 3. Responsibilities

- **High-signal alerts only.** Default posture: do not alert.
- **Urgency classification** across at least four levels:
  - *Critical* — Labeeb needs to know now, regardless of quiet hours.
  - *High* — Labeeb should know soon; respect quiet hours unless
    explicitly overridden by policy.
  - *Normal* — include in the next scheduled briefing.
  - *Informational* — record only; surface on demand.
- **Deduplicate.** Repeated signals from the same source about the
  same entity collapse into a single alert with a count.
- **Batch.** Normal/informational signals roll up into briefings.
- **Quiet hours** are honored unless an alert is critical *and* the
  category is explicitly allowed to break quiet hours.
- **Escalate.** An unacknowledged critical alert escalates per policy
  (re-notify, switch channel, eventually log a failure to reach
  Labeeb).
- **Audit.** Every alert sent is logged.

## 4. Example alert types

Illustrative, not implemented. None of these run until Labeeb
authorizes the corresponding integrations and configures alert
policy.

- "You received an important recruiter email."
- "You have a calendar conflict tomorrow."
- "You have been at the gym for 92 minutes."
- "Your heart rate was unusually elevated during rest."
- "A job matching your criteria was posted."
- "Someone replied to your social media post and may need a response."
- "You forgot to drink water for several hours."
- "A GitHub workflow failed in the Labz repo."
- "There is an email draft ready for approval."

## 5. Inputs

- Read views from Agent 2 over authorized sources.
- Workflow state from Agent 5 (e.g., pending approvals aging out).
- Labeeb's preference profile (quiet hours, channels, do-not-disturb
  exceptions, briefing schedules).

## 6. Outputs and side effects

- Alert dispatch via the configured channel(s).
- Briefing artifacts (daily / weekly / monthly).
- Escalation events.
- Audit entries.

## 7. Approval and audit obligations

- Notifications themselves are classified as actions: low-risk by
  default, but a notification that includes sensitive personal data
  is medium-risk and must follow the same approval rules.
- Cross-channel escalation (e.g., texting after email is ignored) is
  a separate authorization decision, not implicit.

## 8. Failure modes

- **Notification channel unavailable.** Fall back per the escalation
  policy; never silently drop a critical alert.
- **Alert storm.** When the rate of similar alerts exceeds a
  threshold, collapse them and report the storm itself as the
  alert.
- **Stale signal.** If an alert is based on data older than the
  signal's freshness window, suppress and log.
- **Misclassification feedback.** Provide a path for Labeeb to
  reclassify; learn from it without ever auto-promoting an alert
  category past Labeeb's policy.

## 9. Open questions

- Notification surface(s). ADR required.
- Channel-priority order during escalation.
- Whether briefings are generative summaries, structured digests, or
  both.
- How "important" is defined per category (e.g., what makes a
  recruiter email "important"). This will need explicit policy, not
  inference.
