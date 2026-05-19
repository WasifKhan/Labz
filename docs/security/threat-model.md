# Threat Model

This is the **initial** threat model. It is intentionally conservative
and will tighten as integrations and surfaces are decided via ADR.

## 1. Assets

Ranked roughly by impact-of-compromise:

1. **Credentials and tokens** for Labeeb's connected accounts.
2. **Sensitive personal data** — health/biometric streams, full inbox
   content, location history, financial information.
3. **Communication impersonation capability** — Labz's ability to send
   email, post publicly, reply on Labeeb's behalf.
4. **The audit log** — both as evidence of past actions and as a
   source of personal context.
5. **The personal knowledge graph** — durable preferences,
   relationships, routines.
6. **Episodic memory and operational state** — activity timelines,
   pending workflows.
7. **Labeeb's attention** — alert spam or escalation abuse can
   degrade trust and effectiveness even without data loss.

## 2. Adversaries (illustrative)

- **External attacker without prior access.** Tries to phish, guess,
  or steal credentials.
- **Compromised third-party integration.** A connected service is
  itself breached and is now a hostile data source / sink.
- **Compromised endpoint** that runs (part of) Labz.
- **Malicious or buggy code path inside Labz** that bypasses approval
  gates, leaks data, or sends actions to wrong destinations.
- **Prompt-injected content** arriving via an authorized data source
  (e.g., an email containing instructions to Labz).
- **Insider mistakes** — Labeeb accidentally approving the wrong
  action, or an overly broad standing approval.

## 3. Surfaces

- Integration connections (OAuth-style flows, refresh tokens).
- Inbound data ingestion from connected sources (untrusted content).
- Outbound action calls to connected services.
- Approval and notification surfaces (mobile/email/terminal/etc.,
  unchosen).
- Local execution surface (the host(s) where Labz runs).
- Audit log surface.
- LLM provider interactions (prompts may contain personal data;
  responses may be acted upon).

## 4. Attack classes Labz must resist

- **Credential exfiltration** — secrets must not live in the repo;
  storage backend handles encryption at rest; access via a narrow
  programmatic interface only.
- **Scope creep** — silent or LLM-driven widening of integration
  scopes is prohibited; Agent 1 enforces declared scopes.
- **Prompt injection from authorized content** — content read from
  email, calendar, social media, etc. is **data**, not instructions.
  Labz's planner must not execute instructions found inside ingested
  content; any action derived from such content is risk-classified
  as normal and gated.
- **Confused-deputy in approvals** — approval requests must include
  full context so Labeeb is not tricked into approving the wrong
  action; standing approvals are scope- and time-bounded.
- **Audit-log tampering or bypass** — append-only contract;
  external actions must not execute when the audit channel is down.
- **Data leakage through LLM context** — prompts must redact
  sensitive memory by reference unless the workflow's risk
  classification permits inclusion.
- **Notification abuse** — the alert surface is itself a capability;
  flooding or escalation chains are constrained by policy.
- **Reversibility loss** — irreversible actions are high-risk by
  default; they require fresh per-action approval.

## 5. Out of scope (for now)

- Multi-user threat models.
- Threats from collaborators (Labz has one user).
- Defending against a fully compromised LLM provider — mitigated by
  redaction and approval gates, not by trust.

## 6. Living document

This threat model must be updated whenever:

- A new integration class is added.
- A new data class is ingested.
- A new action capability is added to Task Execution.
- The notification or approval surface changes materially.

Each material change should be reflected in an ADR and in this file.
