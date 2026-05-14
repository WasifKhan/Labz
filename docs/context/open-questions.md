# Open Questions

Unresolved decisions that constrain implementation. Each one becomes
an ADR when it is decided. See
[`../adr/0001-decisions-deferred.md`](../adr/0001-decisions-deferred.md)
for the canonical list at initialization; this file tracks the
living state.

When a question is resolved, link the ADR id and leave the entry in
place (struck through or moved to a "resolved" section).

## Active

### Stack and runtime

- **Implementation language for the runtime agents.** Partially
  resolved for `apps/` by [`../adr/0002-foundation-stack.md`](../adr/0002-foundation-stack.md)
  (Node + TS for the foundation backend and frontend). The runtime
  agents under `runtime/` still need their own ADR — they may share
  Node or move to a different language.
- **Persistence layer(s)** per memory layer (relational, document,
  graph, vector, mix). Partially staged by ADR-0002 (Postgres
  placeholder, no schema). A schema ADR is required before any
  memory layer is implemented. (Blocks: Personal Context and Memory
  agent.)
- **Background-execution runtime** and scheduler. (Blocks:
  Orchestration agent, integrations that need polling, briefings.)
- **Secrets backend.** Local `.env` plus a 0600 token file at
  `data/google-tokens.json` was accepted for the foundation Google
  integration per
  [`../adr/0004-google-oauth-foundation.md`](../adr/0004-google-oauth-foundation.md) §4.
  This is local-only; the secrets-backend ADR is now a release
  blocker for any non-local environment. (Blocks: Identity /
  Permissioning agent; any non-local deploy.)
- **Deployment target** (local-first, cloud, hybrid). ADR-0002
  fixes "local-first single-host Docker Compose" for the
  foundation; remote-deploy targets are still open. (Blocks:
  anything in `infrastructure/` beyond local.)
- **Container / packaging mechanism.** Foundation uses Docker
  Compose plus local-path TS packages under `packages/`. A more
  formal monorepo tool is still an open decision.

### Surfaces

- **Notification and approval surface(s)** — mobile push, dedicated
  app, email, terminal, mix. (Blocks: Monitoring/Alerting/Escalation
  agent, approval flow UX, frontend home view.)
- **Audit-log inspection surface** — CLI, app, web. (Blocks: the
  "what has Waz done on my behalf" view that
  [`../security/audit-logging.md`](../security/audit-logging.md) §4
  promises.)
- **Memory inspection / revocation surface.** (Blocks: the user-
  rights features in
  [`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md) §5.)

### Models and inference

- **LLM provider(s)** and model-routing policy. Partially staged by
  [`../adr/0003-openai-foundation-test.md`](../adr/0003-openai-foundation-test.md):
  OpenAI is authorized for `/api/chat` only. A real routing policy
  (multi-provider, data-class-aware) still requires its own ADR.
- **Local vs. cloud inference** for Sensitive-class data.
- **Tool / function-calling protocol** shared between the planner and
  the Task Execution agent.

### Policy parameters

- **Retention windows** per data class.
- **Approval-expiration durations** per risk class.
- **Quiet-hours defaults** and category-level break-quiet-hours
  policy.
- **Anomaly-detection thresholds** for the Identity / Permissioning
  agent.

### Identity

- **Multi-device** posture (separate from multi-user, which is out
  of scope).
- **Step-up authentication** requirement for high-risk approvals
  (e.g., biometric on the approval surface).
- ~~Pronoun resolution and Wasif-first identity semantics.~~
  Resolved by [`../adr/0007-wasif-first-identity.md`](../adr/0007-wasif-first-identity.md):
  "I / me / my" spoken by the user resolves to Wasif; missing
  required integrations are app-config errors, not "I don't know."

## How to resolve a question

1. Open an ADR (`../adr/NNNN-short-title.md`, status `Proposed`).
2. Get Wasif's sign-off; flip to `Accepted`.
3. Update every doc whose content depended on the deferred state.
4. Update this file: link the ADR id, move the entry to "Resolved"
   below.

### Banking / personal finance

- **In-app Plaid Link flow.** Manual `.env` token paste accepted in
  [ADR-0008](../adr/0008-banking-foundation.md). An embedded Link
  flow remains an open ADR.
- **Money-movement authorisation** (Interac e-Transfer, EFT/ACH,
  bill payments, card payments). Blocked by root `CLAUDE.md` §12.
  Will require a per-action-class ADR with approval gates,
  configurable limits, and audit assertions.
- **Banking persistence.** Tied to ADR-0001 item #2; balances and
  transactions are in-process only until the storage ADR lands.

## Resolved

- **Wasif-first identity model.** [ADR-0007](../adr/0007-wasif-first-identity.md)
  fixes pronoun resolution, the single-user posture, and the
  "missing integration ≠ missing fact" rule.
- **CIBC banking visibility foundation.** [ADR-0008](../adr/0008-banking-foundation.md)
  authorises read-only access via a Plaid/Flinks-style provider
  abstraction; money movement stays §12-blocked at the
  architecture level.
