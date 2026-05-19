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

- ~~**Implementation language for the runtime agents.**~~ Resolved
  by [ADR-0026](../adr/0026-runtime-and-integrations-scaffold-disposition.md):
  the runtime is hosted by `apps/backend/` (Node 20 + TS 5 per
  ADR-0002). The `runtime/` directory remains a doc-only anchor.
  Reviving a separate runtime process requires a new ADR superseding
  ADR-0026.
- **Persistence layer(s)** per memory layer (relational, document,
  graph, vector, mix). Partially staged by ADR-0002 (Postgres
  placeholder, no schema). The foundation slice now lives on
  SQLite under
  [`../adr/0021-persistent-memory-and-labeeb-transparency.md`](../adr/0021-persistent-memory-and-labeeb-transparency.md)
  with the conversation log, durable memory, source-summaries, and
  widget-snapshots tables (schema_version = 8). Embedding /
  semantic recall and cross-device sync remain open follow-ups.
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
  foundation; the public-but-private hosted layout — Vercel
  (frontend) + Render persistent container (backend) — is fixed by
  [ADR-0022](../adr/0022-public-hosting-private-access.md). Local
  Docker Compose remains the dev mode. Other remote-deploy targets
  remain open. (Blocks: anything in `infrastructure/` beyond local
  or this layout.)
- **Container / packaging mechanism.** Foundation uses Docker
  Compose plus local-path TS packages under `packages/`. A more
  formal monorepo tool is still an open decision.

### Surfaces

- **Notification and approval surface(s)** — mobile push, dedicated
  app, email, terminal, mix. (Blocks: Monitoring/Alerting/Escalation
  agent, approval flow UX, frontend home view.)
- **Audit-log inspection surface** — CLI, app, web. (Blocks: the
  "what has Labz done on my behalf" view that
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
- ~~Pronoun resolution and Labeeb-first identity semantics.~~
  Resolved by [`../adr/0007-labeeb-first-identity.md`](../adr/0007-labeeb-first-identity.md):
  "I / me / my" spoken by the user resolves to Labeeb; missing
  required integrations are app-config errors, not "I don't know."
- ~~AI-Labeeb product identity.~~ Resolved by
  [`../adr/0031-ai-labeeb-identity.md`](../adr/0031-ai-labeeb-identity.md):
  Labz is AI Labeeb, "Labz" is the casual name for AI Labeeb, the human
  user is real Labeeb, and shared-context pronouns like "we / our" are
  memory/context lookups.

## How to resolve a question

1. Open an ADR (`../adr/NNNN-short-title.md`, status `Proposed`).
2. Get Labeeb's sign-off; flip to `Accepted`.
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

- **Labeeb-first identity model.** [ADR-0007](../adr/0007-labeeb-first-identity.md)
  fixes pronoun resolution, the single-user posture, and the
  "missing integration ≠ missing fact" rule.
- **AI-Labeeb identity model.** [ADR-0031](../adr/0031-ai-labeeb-identity.md)
  fixes Labz as AI Labeeb, real Labeeb as the human authority,
  identity-based banter boundaries, shared-context memory semantics,
  and direct identity answer expectations.
- **CIBC banking visibility foundation.** [ADR-0008](../adr/0008-banking-foundation.md)
  authorises read-only access via a Plaid/Flinks-style provider
  abstraction; money movement stays §12-blocked at the
  architecture level.
- **Google comprehensive mutation surface.** [ADR-0009](../adr/0009-google-comprehensive-mutation.md)
  authorises the full Gmail / Calendar / Drive / Docs / Contacts
  mutation set under per-action approval gates, supersedes
  ADR-0004's read-only scope table and ADR-0006's `gmail.send`
  scope row, and resolves the bootstrap-token over-scoping finding
  (the existing `GOOGLE_REFRESH_TOKEN` is now within the authorized
  scope set).
- **Runtime / integrations scaffold disposition.**
  [ADR-0026](../adr/0026-runtime-and-integrations-scaffold-disposition.md)
  retires the ADR-0001 plan to split the integration gateway and
  five conceptual agents into a separate `runtime/` package. The
  backend (`apps/backend/`) is the legitimate home for integration
  seams, permissioning, audit, approvals, durable memory, and the
  in-process scheduler. `runtime/` keeps its scoped README as a
  doc-only forwarding pointer; the `integrations/` scaffold was
  deleted in the 2026-05-16 dedup sweep — no scaffold replaces it.
- **Automated CAPTCHA resolution (Band A — `jobs.application.*`
  only).** [ADR-0019](../adr/0019-automated-captcha-resolution.md)
  authorises a third-party CAPTCHA solver (2Captcha) for the
  browser-driven apply flow. Off by default
  (`CAPTCHA_SOLVER_LIVE=false`); when on, only the per-(action,
  challenge) allowlist pairs may invoke the solver. Bands B (read-
  only surfaces) and C (all high-risk surfaces) remain unaccepted —
  widening to either requires a successor ADR. Gmail send,
  Calendar / Drive mutations, and banking keep their pre-ADR-0019
  CAPTCHA short-circuit posture.

## Implementation follow-ups

Non-blocking follow-ups surfaced by `/review` during the ADR-0009
implementation cycle. Each is recorded so it survives session
boundaries; none gate the ADR.

- **Route duplication across `apps/backend/src/routes/google/`.**
  The 2026-05-17 structural refactor split the former
  `routes/google.ts` mega-file into per-surface modules under
  `routes/google/` (`attachment.ts`, `auth.ts`, `gmail-read.ts`,
  `gmail-write.ts`, `calendar.ts`, `drive.ts`, `docs.ts`,
  `contacts.ts`, `index.ts`, `_helpers.ts`); `routes/google.ts` is
  now a 1-line façade. The 17 prepare/execute pairs still follow an
  identical shape across the new files. A
  `pair(app, "<surface>/<verb>", parser, prepareFn, executeFn)`
  builder would cut the duplication. Source: ADR-0009 `/review`.
- **`prepares` map eviction in `services/google-mutations/_base.ts`.**
  TTL-gated at execute time only. A long-running process retains
  expired prepares indefinitely. Add a size cap or lazy sweep
  (mirror the audit ring buffer's approach). Source: ADR-0009
  `/review`.
- **Rate limits on high-risk prepare endpoints.** ADR-0006 §8
  introduced a local rate limit for `gmail.send`. ADR-0009 did not
  extend it. Irreversible classes (`gmail.message.delete`,
  `drive.file.delete`, `drive.permission.modify` with link-share,
  `calendar.event.delete`, `contacts.contact.delete`) deserve at
  least the same posture. Future hardening pass. Source: ADR-0009
  `/review`.
- **Audit-log durability.** `services/audit.ts` is an in-memory
  ring buffer (`isDurable() === false`). Per
  [`../security/audit-logging.md`](../security/audit-logging.md) §5,
  med/high-risk actions should block when the log is unavailable;
  today the in-memory log is always "available." Swap to durable
  storage when the audit-tier ADR lands. Known foundation-slice
  limitation. Source: ADR-0009 `/review`.
- **Audit tamper-evidence.** Add a hash-chain or signed-entry
  mechanism. More valuable now that the audit log carries real
  mutation fingerprints (content hashes, structural summaries).
  Future ADR; relates to
  [`../security/audit-logging.md`](../security/audit-logging.md)
  §9. Source: ADR-0009 `/review`.
- **`FileTokenStore` and ADR-0001 #6.** Drop a `// TODO(ADR-0001
  #6)` comment at the `FileTokenStore` call site in
  `apps/backend/src/services/google/index.ts` referencing the secrets-
  backend deferral. Required release blocker for any non-local
  deployment. Source: ADR-0009 `/review`.
- **`outcome: "timed-out"` audit enum.** `executeMedHighAction`
  emits `outcome: "timed-out"` for expired approvals. Verify it is
  in the formal `AuditEntry.outcome` enum (`packages/contracts` or
  the audit service). If not, either extend the enum or change the
  emitted value. Source: ADR-0009 `/review`.
- **Contract-side `requiresFreshApproval` field on
  `ApprovalRequest`.** Frontend currently derives it from
  `riskClass === "high"`. Promote it to a typed contract field so
  the frontend does not reverse-engineer it. Source: ADR-0009
  `/review`.
- **Server-side typed `payloadPreview`.** Backend serializes a JSON
  string; frontend JSON-parses and casts. The contract is typed;
  the transport is stringly-typed. Future refactor to align
  transport with contract. Source: ADR-0009 `/review`.
- **Drive / Docs / Gmail payload context fields.** Frontend flagged
  missing context fields: label display names (vs ids), full file
  path, owner email, message snippets for trash/delete, per-
  paragraph diff regions for Docs. Each is a per-action contract
  enrichment; future work. Source: ADR-0009 `/review`.
