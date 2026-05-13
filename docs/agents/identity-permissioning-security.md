# Agent 1 — Identity, Permissioning, and Security

## 1. Purpose

The trust root of Waz. Every authorized read, every external action,
every credential access, and every approval flows through this agent.
No other agent reaches outside Waz without consulting it.

## 2. Scope

**In scope**

- User identity and session model (initially single-user: Wasif).
- Account-connection lifecycle (connect, authorize, refresh, revoke).
- Scoped-permission enforcement for every integration.
- Secrets storage interface (the *interface*, not the backend — backend
  is an open question; see [`../adr/`](../adr/)).
- Approval workflow execution (issue, record, expire, revoke).
- Audit log: every external action, every memory write touching
  sensitive data, every approval decision.
- Detection and response for suspicious or unauthorized behavior.
- Enforcement of data-minimization and retention policy at the read
  path.

**Out of scope**

- Building the personal-context model (Agent 2).
- Performing the action itself (Agent 3).
- Deciding when to notify Wasif (Agent 4).
- Multi-step workflow planning (Agent 5).

## 3. Responsibilities

- **Authenticate** Wasif to Waz.
- **Authorize** every cross-agent and cross-system request against the
  current set of permissions.
- **Manage account connections** through scoped OAuth (or equivalent
  authorization protocol per integration). Record the granted scopes,
  not just the fact of connection.
- **Rotate credentials** on a defined cadence and on demand.
- **Mediate every external action.** No agent calls a third-party API
  directly; all calls go through a permission-checked gateway managed
  here.
- **Run approval workflows** for medium- and high-risk actions per
  [`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md).
- **Maintain the audit log** — append-only, source-attributed, queryable
  by Wasif.
- **Detect anomalies** — unexpected scope expansions, action bursts,
  unfamiliar destinations, repeated approval rejections.
- **Enforce least privilege.** When a request can be served with a
  narrower scope, narrow it.

## 4. Inputs

- Explicit Wasif input (connect this account, approve this draft,
  revoke that scope).
- Action requests from other agents, with declared risk class and
  required scopes.
- Credential rotation events.
- Anomaly signals (failed auth, scope mismatches, unexpected
  destinations).

## 5. Outputs and side effects

- Authorization decisions (allow / deny / require-approval).
- Approval requests routed to the human-in-the-loop channel
  (see [`../workflows/human-in-the-loop.md`](../workflows/human-in-the-loop.md)).
- Audit-log entries (see [`../security/audit-logging.md`](../security/audit-logging.md)).
- Credential refresh / rotation.
- Revocation propagation to memory and active workflows.

## 6. Approval and audit obligations

- Every authorization decision is logged with: caller agent, target
  system, requested scope, granted scope, risk class, decision,
  approver (if any), timestamp.
- Approvals are never silent. Even auto-approved low-risk actions
  produce an audit entry.
- High-risk actions cannot proceed without a fresh, scope-matching
  approval. Caching is not permitted; standing approvals must be
  explicit, time-bounded, scope-bounded, and revocable.

## 7. Failure modes

- **Credential expired / refresh failed.** Block dependent actions,
  surface a re-auth request, do not silently degrade.
- **Approval timeout.** The action does not execute. The orchestrator
  is notified; a queued retry is permissible only if the action class
  allows it.
- **Audit-log write failure.** Treated as critical. External actions
  must not execute when the audit channel is unavailable.
- **Anomaly detected.** Pause the affected workflow class, notify
  Wasif via the highest-priority alert channel, require manual
  reset.
- **Permission revoked mid-flight.** Cancel pending actions in that
  scope; mark drafts as orphaned; do not retry under the revoked
  scope.

## 8. Open questions

- Secrets backend (system keychain, dedicated vault, encrypted file,
  cloud KMS). ADR required.
- Approval UX surface (mobile push, terminal prompt, email, a
  dedicated app). ADR required.
- Anomaly-detection policy: thresholds, learning vs. rule-based.
- Audit-log durability tier and retention period.
- Whether to require step-up authentication for high-risk approvals
  (e.g., biometric on approval surface).
