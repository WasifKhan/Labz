# Agent 1 — Identity, Permissioning, and Security

## 1. Purpose

The trust root of Labz. Every authorized read, every external action,
every credential access, and every approval flows through this agent.
No other agent reaches outside Labz without consulting it.

## 2. Scope

**In scope**

- User identity and session model (single-user: real Labeeb; Labz is AI
  Labeeb per ADR-0031).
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
- Deciding when to notify Labeeb (Agent 4).
- Multi-step workflow planning (Agent 5).

## 3. Responsibilities

- **Authenticate** Labeeb to Labz.
- **Preserve the control hierarchy.** Real Labeeb is the human
  authority. Labz / AI Labeeb may act only through authorized,
  risk-classified, audited pathways and must not treat internal
  identity as permission to impersonate Labeeb externally.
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
- **Enforce fresh-approval semantics** for the action classes flagged
  `requiresFreshApproval` in the permissions catalog. A grant cannot
  be reused across action invocations; a new approval issuance is
  required per call. Authorized fresh-approval classes today are
  fixed by [`../adr/0006-gmail-send-authorized.md`](../adr/0006-gmail-send-authorized.md)
  and [`../adr/0009-google-comprehensive-mutation.md`](../adr/0009-google-comprehensive-mutation.md)
  §3 (deletes, sharing changes, externally-visible calendar
  modifies, and send).
- **Maintain the audit log** — append-only, source-attributed, queryable
  by Labeeb. For mutation classes, emit the five-event chain in
  [`../security/audit-logging.md`](../security/audit-logging.md) §7
  (`prepare → approvals.issued → approvals.granted|denied →
  execute attempt → execute outcome`).
- **Enforce the OAuth-scope allowlist.** Per
  [`../integrations/google.md`](../integrations/google.md) §3 (set
  by [`ADR-0009 §1`](../adr/0009-google-comprehensive-mutation.md)),
  the Google allowlist is exactly: `openid email profile`,
  `gmail.modify`, `calendar`, `drive`, `documents`, `contacts`. A
  token that carries any scope outside this set is rejected at
  bootstrap and at refresh; the rejection is treated as a
  configuration error to surface, not a license to broaden (root
  [`CLAUDE.md`](../../CLAUDE.md) §5.1).
- **Actively reject forbidden scope fragments.** Even though the
  ADR-0009 allowlist is wider than ADR-0004's, the forbidden-fragment
  filter still actively rejects: Workspace admin scopes
  (`admin.directory.*`, `admin.reports.*`, `admin.datatransfer.*`,
  and any other `admin.*` namespace), `drive.scripts` and any Apps
  Script execution scope, `gmail.metadata`, Gmail settings scopes
  (filters, forwarding addresses, vacation responder), and any
  domain-wide-delegation scope.
- **Detect anomalies** — unexpected scope expansions, action bursts,
  unfamiliar destinations, repeated approval rejections.
- **Enforce least privilege.** When a request can be served with a
  narrower scope, narrow it. ADR-0009 widened the *consent-time*
  scope set so the existing wider-scoped refresh token at bootstrap
  is accepted, but at runtime the gating layer is **action-level
  authorization** — the action-class catalogue in
  [`../integrations/google.md`](../integrations/google.md) §5 plus
  the approval gate. A scope the token carries is **not** a license
  to use it; only a classified, approved action class is.

## 4. Inputs

- Explicit Labeeb input (connect this account, approve this draft,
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
  Labeeb via the highest-priority alert channel, require manual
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
