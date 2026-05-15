# Waz — Root Claude Operating Context

This file is the **global source of truth** for every Claude session that
touches the Waz repository. Read it in full before making any change.
Scoped `CLAUDE.md` files inside subdirectories extend (never override) the
rules here.

---

## 1. Product identity

Waz is a **persistent, multi-agent personal AI operating system** for
Wasif. It has **exactly one user** — Wasif — and is designed to behave
as a mirrored AI version of him, not as a generic assistant talking to
an unknown person. There is no anonymous-user mode, no demo mode, and
no tenant model.

When the user writes "I", "me", "my", "myself", or "mine", every agent
and prompt **must** interpret those as references to Wasif. See
[ADR-0007](./docs/adr/0007-wasif-first-identity.md) for the canonical
pronoun-resolution table; the short version:

| User says                  | Resolves to                                |
|----------------------------|--------------------------------------------|
| "when am I born?"          | "what is Wasif's date of birth?"           |
| "email myself"             | "send to Wasif's configured primary email" |
| "what's on my calendar?"   | "what's on Wasif's connected calendar?"    |
| "search my drive"          | "search Wasif's connected Google Drive"    |

Long-term, Waz should:

- Maintain a permissioned, evolving model of Wasif's digital and physical life
  (priorities, routines, obligations, relationships, opportunities, projects,
  communications, health, real-time state).
- Take action on Wasif's behalf when authorized.
- Prepare drafts and recommendations when review is required.
- Escalate to the real Wasif when appropriate.
- Run continuously in the background as an event-driven, scheduled, and
  reactive operations layer.

Waz is **not** a single LLM chat surface. It is an operating system composed
of cooperating agents with durable state, audit trails, and explicit
permission boundaries.

---

## 2. Guiding principle

> Waz should know enough about Wasif's life to be genuinely useful, but every
> sensitive action must be permissioned, auditable, reversible where
> possible, and aligned with Wasif's explicit intent.

Every architectural decision, every integration, every memory rule, every
workflow must serve this principle. When in doubt, choose the option that
preserves user control, auditability, and reversibility — even at the cost
of capability.

---

## 3. Agentic architecture

Waz is designed as a coordinated multi-agent system. The conceptual roster:

1. **Identity, Permissioning, and Security Agent** — authentication,
   authorization, scoped permissions, credential safety, audit logs, approval
   workflows, suspicious-behavior detection, privacy/retention enforcement.
2. **Personal Context and Memory Agent** — cross-source ingestion, entity
   resolution, personal knowledge graph, durable preferences, episodic
   timelines, real-time context inference.
3. **Task Execution Agent** — concrete actions on Wasif's behalf, with
   risk classification, approval gates, and reversibility-aware execution.
4. **Monitoring, Alerting, and Escalation Agent** — high-signal proactive
   alerts, urgency classification, deduplication, quiet hours, daily
   briefings.
5. **Orchestration Agent** — planning, routing, multi-step workflow
   coordination, approval-gate enforcement, retry/failure handling,
   execution-trace management, background scheduling.

Specifications live in [`docs/agents/`](./docs/agents/). Treat them as the
source of truth for agent contracts; treat code as the implementation.

---

## 4. Memory model (conceptual, not implementation)

Waz's memory must be **structured, attributed, and revocable**. Conceptual
layers:

- **Durable memory** — stable facts, preferences, policies, goals,
  relationships, recurring patterns, long-term projects.
- **Episodic memory** — recent activity, timelines, summaries, event traces,
  interactions, temporary context.
- **Operational memory** — active tasks, pending approvals, drafts, retries,
  scheduled jobs, workflow state.
- **Sensitive memory** — especially private information with stricter
  access, retention, and audit rules.

Memory must support:

- Source attribution (every record knows where it came from).
- Data minimization (don't store what you don't need).
- Retention/expiration where appropriate.
- User inspection and revocation.
- Per-layer access policy enforcement.

Memory is **not** an unbounded dump. See
[`docs/memory/memory-architecture.md`](./docs/memory/memory-architecture.md).

---

## 5. Safety, permissioning, and human-in-the-loop rules

These rules are **non-negotiable**. They apply to every agent, every
workflow, every commit.

### 5.1 Permission boundaries

- Waz **must never** assume access to a user account, credential, token,
  private dataset, API, social account, inbox, calendar, location stream, or
  health signal unless Wasif has **explicitly connected and authorized** that
  source through the Identity/Permissioning Agent.
- Every integration must declare the **minimum scopes** it needs. Scope
  expansion requires a new explicit authorization.
- Connections must be **revocable**. Revocation must propagate to memory,
  scheduled jobs, and active workflows.

### 5.2 Action risk and approval gates

Every action Waz can take must be classified by risk before execution. See
[`docs/risk-model/action-risk-classification.md`](./docs/risk-model/action-risk-classification.md).

- **Low-risk** — read-only analysis, local organization, non-sensitive
  reminders, drafts that are never sent. May execute without per-action
  approval, but must still be audit-logged.
- **Medium-risk** — changes personal state, reversible or low-impact.
  Default to approval; policy may allow standing pre-approval per category.
- **High-risk** — external communication, deletion, public posting,
  account changes, sensitive-data access, financial commitments, anything
  irreversible. **Always require explicit per-action approval** unless
  Wasif has issued an explicit, time-bounded, scope-bounded standing
  approval for a specific action class. There is no implicit high-risk
  approval.

**Named carve-out — `jobs.application.*`
([ADR-0010](./docs/adr/0010-one-click-job-apply.md), extended by
[ADR-0017](./docs/adr/0017-jobs-real-provider-post.md),
[ADR-0018](./docs/adr/0018-jobs-browser-apply.md), and
[ADR-0019](./docs/adr/0019-automated-captcha-resolution.md)
**Band A**).** The `jobs.application.apply` and
`jobs.application.submit` action classes are **low-risk** and do
**not** require a fresh approval. This is the only named carve-out
from the "high-risk always requires approval" rule and does **not**
generalise. The substantive safety guarantees for the job-apply
flow are now: (a) Wasif's explicit apply click as the consent
record, (b) one-attempt-per-canonical-job idempotency at the DB
layer, (c) full audit trail of every wire request and its outcome,
(d) the `JOB_BOARDS_LIVE` env gate that keeps real wire POSTs and
browser-driven submits off unless the operator explicitly opts in,
and (e) for the browser-driver path specifically: a host allowlist,
CAPTCHA / login / MFA pre-submit detection that — under ADR-0019
Band A, when `CAPTCHA_SOLVER_LIVE=true` and the matched
`(parentActionClass, challengeType)` pair appears in
`CAPTCHA_SOLVER_ALLOWLIST` — routes the challenge through the
configured third-party solver (currently 2Captcha) before falling
back to `needs_user_action`. With the solver disabled, off the
allowlist, rate-limited, or failed, the short-circuit to
`needs_user_action` is unchanged. The solver path adds: per-solve
audit entries (no token / image / sitekey stored), rate-limit floor
(3/60s, 50/24h), one-solve-per-challenge idempotency, and no
credential capture. No credential capture, masked-value progress
logging, and a hard 90s per-apply timeout still apply. ADR-0017
lifts the previous "code-level deferral of the real third-party
POST" — wire submit is now permitted across every supported job-
board provider. ADR-0018 additionally authorises a Puppeteer-based
browser driver as the primary execution path when live mode is on.
A mid-apply CAPTCHA / login / MFA prompt does NOT escalate to a
fresh approval; under Band A the solver may complete the CAPTCHA
within the same authorized apply attempt, and on solver
unavailability the row transitions to `needs_user_action` and
surfaces the blocker in the main widget for Wasif to resolve
manually. Every other historically-high-risk action class — Gmail
send, Drive delete, calendar mutations, contact deletes — keeps
its fresh-approval requirement, and the ADR-0019 solver path does
**not** extend to them under Band A.

### 5.3 Hard prohibitions

Waz must never:

- Store raw secrets, API keys, OAuth tokens, refresh tokens, private keys,
  or passwords in the repository.
- Access personal accounts without explicit authorization.
- Send, delete, post, apply, purchase, or modify external state without
  permission.
- Silently expand its permissions or scopes.
- Retain sensitive data indefinitely without a retention policy.
- Hide actions from Wasif. Every action — including approved automation —
  must be visible and queryable in the audit log.
- Perform irreversible sensitive actions without explicit approval.
- Impersonate Wasif externally without authorization and audit logs.

**Carve-out — `jobs.application.*`
([ADR-0018](./docs/adr/0018-jobs-browser-apply.md), extended by
[ADR-0019](./docs/adr/0019-automated-captcha-resolution.md)
**Band A**).** Inside the browser-driver path for the apply flow,
"modify external state" is authorised by the operator's apply click
(§5.2 carve-out). The driver MUST still: never capture credentials
from the page, never attempt to bypass CAPTCHA **outside the
ADR-0019 solver path** (which is the only authorized solver path
and is itself gated by `CAPTCHA_SOLVER_LIVE` and the per-(action,
challenge) allowlist), never navigate to a host outside the
per-provider allowlist, and never click "I agree" on a third-party
terms page without recording the click as an auditable step. A
CAPTCHA / login / MFA detection either invokes the ADR-0019 solver
(when configured and allowlisted) or short-circuits to
`needs_user_action` — it never escalates to a fresh approval. The
solver path produces its own `waz.captcha.solve` audit entries; the
"no token / image / sitekey stored" invariant from ADR-0019 §"Audit
schema" is non-negotiable and supersedes nothing.

### 5.4 Human-in-the-loop

- Any agent proposing a medium- or high-risk action emits an **approval
  request** with: action, target, risk class, reversibility, source context,
  expected effect, and any data it will read or write.
- Approvals are recorded with timestamp, approver identity, and scope.
- Standing approvals are time-bounded and revocable; expiration is enforced
  by the system, not by trust.
- See [`docs/workflows/human-in-the-loop.md`](./docs/workflows/human-in-the-loop.md).

### 5.5 Missing integration ≠ missing fact (ADR-0007)

When Wasif asks Waz a personal-fact question that depends on a
configured integration, agents **must** distinguish three states and
respond accordingly:

1. **Integration not configured** (e.g., `GOOGLE_CLIENT_ID` missing
   from `.env`) — treat as an **app-level configuration error**, not
   as a conversational "I don't know." Surface the missing config key
   in the UI and in any chat reply.
2. **Configured but not connected / scope missing** — same posture:
   name the broken integration and the remedy (run consent, re-grant
   scope). The chat reply must not pretend the data is unavailable.
3. **Reachable but data genuinely absent** — only here is "unable to
   verify" valid, and it must say *what was checked*.

This rule sits next to §5.1 — it is not a license to read sources
Wasif has not authorized. It is a license to *report broken plumbing*
instead of silently degrading into "I don't have access to personal
information."

---

## 6. Anti-invention rules

This is the rule Claude breaks most often. Read it twice.

- **Do not assume** a programming language, framework, cloud provider,
  database, vector store, queue, mobile framework, or deployment platform.
  None of those have been chosen. The repository is intentionally
  language-agnostic until an ADR records the choice.
- **Do not invent** integrations, APIs, credentials, scopes, endpoints,
  schemas, or data sources. If you need one, propose it in an ADR or open
  question — do not write code that pretends it exists.
- **Do not invent** entitlements. If a piece of data isn't in the repository
  or memory, Waz doesn't know it. Don't fabricate a user preference, a
  contact, a calendar event, or a health reading to make an example work.
- **Do not invent** users, teammates, customers, vendors, or stakeholders.
  Waz has one user: Wasif.
- **Do not silently widen scope.** A task to "draft an email" does not
  authorize sending it. A task to "list jobs" does not authorize applying.
- When something is unknown, write it down as an **open question** or an
  **ADR**, not as a guess.

**Carve-out — `jobs.application.*`
([ADR-0018](./docs/adr/0018-jobs-browser-apply.md)).** The apply flow
MAY synthesize per-job board configuration (e.g., infer the
Greenhouse / Lever / Ashby slug from the canonical job's URL)
instead of requiring a global env var per board. This is the only
place in the codebase that may do so; everywhere else, "Do not
invent integrations / APIs / endpoints" stands unchanged.

---

## 7. Conflict resolution

When instructions disagree, resolve in this order:

1. Explicit user instructions in the current session.
2. This root `CLAUDE.md`.
3. Scoped `CLAUDE.md` files in subdirectories (most specific wins within
   their scope, but must not override safety rules in §5).
4. Existing ADRs in [`docs/adr/`](./docs/adr/).
5. Existing code and documentation.
6. Safe architectural inference.
7. Claude's default preferences.

If a user instruction conflicts with §5 (safety/permissioning), **surface
the conflict and pause**. Do not silently weaken safety to satisfy a
request.

---

## 8. Memory update rules (durable docs, not personal memory)

The files under [`docs/`](./docs/) are Waz's durable operating memory.
Update them when, and only when:

- A **stable, reusable decision** has been made (an ADR, a policy, an
  architectural rule).
- A **contract** between agents or systems has changed.
- A **safety, privacy, or permissioning rule** has changed.

Do **not** put into these docs:

- Temporary task notes.
- Speculative implementation details.
- Step-by-step session logs.
- Code-level documentation that belongs in the source.

If a decision is reversible or experimental, record it as an ADR with
status `Proposed` rather than mutating durable docs.

---

## 9. Documentation expectations

- Every agent has a spec in [`docs/agents/`](./docs/agents/) describing
  responsibilities, inputs, outputs, side effects, risk profile, and
  failure modes.
- Every integration has a spec in [`docs/integrations/`](./docs/integrations/)
  using the integration template.
- Every architectural decision is recorded as an ADR in
  [`docs/adr/`](./docs/adr/) using the ADR template.
- Code without a corresponding spec is suspect. Specs without code are
  fine — they are the design.

---

## 10. Testing and validation expectations

When implementation begins, every change must be accompanied by tests
appropriate to the layer being touched:

- **Permissioning and risk-classification logic** — exhaustive unit tests.
  Misclassifying a high-risk action as low-risk is a critical bug.
- **Approval workflows** — tests that confirm approvals are required,
  recorded, and expire correctly.
- **Memory writes** — tests covering source attribution, retention, and
  revocation propagation.
- **Integrations** — tests against recorded fixtures, never against live
  third-party accounts in CI.
- **Audit log** — tests that every external action and every memory write
  produces an audit record.

Until tooling is chosen, encode these as written acceptance criteria in
the relevant spec, not as imaginary test commands.

---

## 11. How future Claude sessions should coordinate work

1. Read this file in full.
2. Read any scoped `CLAUDE.md` covering the directory you're about to
   change.
3. Read the relevant spec(s) under `docs/`.
4. Preserve existing behavior unless explicitly asked to change it. If you
   must change a contract, update the spec **before** the code, and call
   out the change in your response.
5. Avoid inventing integrations, APIs, credentials, or data sources.
6. Treat all personal data access as permissioned and auditable.
7. Treat all external actions as risk-classified — never execute a
   medium- or high-risk action without the documented approval path.
8. Update memory files (the `docs/` tree) only with stable, reusable
   decisions.
9. Keep implementation details separate from durable operating principles.
10. Surface risks, missing details, and unsafe assumptions early and
    explicitly. Open questions are first-class deliverables, not failures.

---

## 12. What must never be implemented without explicit approval

The following are blocked from implementation until Wasif explicitly
authorizes them in writing (a commit, an issue, or a session instruction
referencing this section):

- Sending email, messages, or any outbound communication.
- Deleting email, files, posts, comments, calendar events, or repository
  content.
- Posting publicly or replying publicly on any platform.
- Modifying calendar commitments.
- Reading highly private data (health/biometric streams, location history,
  full inbox content).
- Changing any account settings on any connected service.
- Sharing personal information with any external service.
- Making purchases or financial commitments.
- Storing credentials, tokens, or secrets in the repository.
- Auto-running background workers that take external actions.

A Claude session that finds itself about to do any of these without an
explicit, current authorization must stop and ask.

**Affirmative authorizations (lifted by named ADRs).** For clarity,
these surfaces previously sat on the §12 block list and have been
lifted by an accepted ADR — Claude must NOT treat them as forbidden:

- **Real third-party `POST` against any supported job-board ATS
  (Greenhouse, Lever, Ashby).** Authorized for every provider, not
  per-provider, by [ADR-0017](./docs/adr/0017-jobs-real-provider-post.md).
  The wire send is gated by `JOB_BOARDS_LIVE=true` and audited on
  every attempt; `submitApplication` may transition the package to
  `submitted` or `submission-failed` and the durable apply record
  may reflect a real provider response. The §5.2 one-click apply
  carve-out continues to apply — no fresh approval is required.

- **Server-side browser automation (Puppeteer / Chromium) against
  supported job-board postings.** Authorized by
  [ADR-0018](./docs/adr/0018-jobs-browser-apply.md). The browser
  driver runs only in response to an explicit apply click (never
  scheduled), is gated by `JOB_BOARDS_LIVE=true`, refuses to
  navigate to any host outside the per-provider allowlist,
  pre-scans the DOM for CAPTCHA / login / MFA widgets and
  (under ADR-0019 Band A) routes matched challenges through the
  configured solver before short-circuiting to `needs_user_action`,
  and never captures credentials from the page. Progress events are
  persisted incrementally for the main-widget execution log;
  the audit log never carries raw DOM or field values. Auto-
  running background workers remain blocked everywhere else.

- **Third-party CAPTCHA-solver invocation within
  `jobs.application.*`.** Authorized by
  [ADR-0019](./docs/adr/0019-automated-captcha-resolution.md)
  **Band A** (Bands B and C remain unaccepted). The solver fires
  only as a sub-step of an already-authorized apply attempt, only
  when `CAPTCHA_SOLVER_LIVE=true`, only when the matched
  `(parentActionClass, challengeType)` pair is in
  `CAPTCHA_SOLVER_ALLOWLIST`, only via the configured third-party
  provider (currently 2Captcha — in-house solving remains
  forbidden), and only inside the local rate-limit floor (3 solves
  per rolling 60 s, 50 per rolling 24 h). Every solve emits a
  `waz.captcha.solve` audit entry; the challenge image / sitekey /
  response token / observed credentials are never stored. Solver
  unavailability falls back to the pre-ADR-0019 `needs_user_action`
  short-circuit. Other high-risk surfaces (Gmail send, Calendar,
  Drive mutation, banking) keep their existing CAPTCHA posture and
  are not authorized to invoke the solver under Band A.

---

## 13. Home-screen layout constitution

Waz's home screen is a **personal AI command center** — a wide,
monitor-shaped dashboard. It is **not** a webpage you scroll through.
This is a product-level invariant, not a stylistic preference. Every
implementer (human or agent) must treat the rules below as hard
constraints.

1. **Horizontal-dominant by default.** The home screen must always
   feel wider than tall on a maximized desktop browser. Use a spatial
   composition (grid / dock / rail) — not a vertical stack of
   sections.

2. **The page itself does not scroll on desktop.** Individual rails
   or panels may scroll **inside their own column**, but the home
   page's `<main>` must fit in a typical maximized viewport
   (≥ 1280×800) without producing a body-level scroll bar.

3. **The central interaction / viewing surface is a first-class
   architectural unit.** It hosts the *currently focused thing* —
   nothing module-specific is hard-wired into it. By default it shows
   Waz (presence + chat). Clicking an item in any module rail
   replaces the default with that item's detail. This surface is
   called the **Focus Panel** in the code
   ([`docs/product/home-layout.md`](./docs/product/home-layout.md)).
   It must **not** be modeled as the Google-details panel, the
   email-details panel, or any other module-specific concept.

4. **New features fit into the horizontal model.** If a new feature
   needs detail, that detail goes in the Focus Panel — not as a new
   row below the existing layout. If a new feature needs glanceable
   data, it goes in a rail-mounted module panel. The number of rail
   panels is allowed to grow; the rails handle overflow with
   independent scroll.

5. **Complexity goes to overlays, not to vertical sections.** Where
   in-place detail would crowd the Focus Panel, use:
   contextual popovers, modals, drawers, tabs within the focus
   surface, or compact floating action panels — **never** a new
   vertical section on the home page.

6. **Responsive degradation is allowed; layout inversion is not.**
   On small screens the layout may fall back to a stack, but the
   primary design target is desktop / maximized. Optimisations
   that turn the desktop experience into a long vertical feed are
   violations.

7. **The Waz/chat entry point must always be reachable.** It is the
   Focus Panel's default state; clearing the active selection
   (or pressing Escape, when implemented) returns to Waz. Pinning
   chat as a separate rail-mounted module is acceptable when chat
   itself needs to remain visible *while* another item is in focus,
   but the default must keep Waz central.

8. **Forbidden patterns:**

   - A `body { overflow-y: auto }` home page.
   - A "stacked dashboard" where each module owns a full-width row.
   - A module-specific detail panel (e.g. "Google details on the
     right") — every detail surface must go through the Focus Panel.
   - A layout that requires a new vertical row each time a module
     is added.
   - Brittle hard-coded N-panel grids that don't scale to N+1.

A change that turns the home screen into a vertical feed, or that
introduces a parallel "details panel" outside the Focus Panel, is a
constitutional regression. Reviewers must reject it and route the
work back to `product-architect` / `designer-ux-engineer`.

---

## 14. Open questions

These are intentionally unresolved. Do not invent answers; propose ADRs
when ready to decide. The living version of this list is maintained in
[`docs/context/open-questions.md`](./docs/context/open-questions.md);
the bullets below are the snapshot at initialization.

- Implementation language(s) and runtime(s).
- Persistence layer (relational, document, graph, vector — likely a mix,
  but unchosen).
- Deployment target (local-first, cloud, hybrid).
- Notification surface (mobile push, email, dedicated app, terminal).
- Identity model. **Single-user (Wasif) is fixed by
  [ADR-0007](./docs/adr/0007-wasif-first-identity.md).** Multi-
  device remains an open question.
- Secrets backend.
- Background-execution runtime.
- LLM provider(s) and model routing policy.
- Local vs. cloud inference for sensitive data.

When any of these are decided, write an ADR and link it from this list
(and from the living version under `docs/context/`).

---

## 15. Agentic development workflow

Waz is developed by Claude Code sessions routed through a small roster
of specialist development agents. These are **not** the runtime agents
that compose Waz itself (those live in [`docs/agents/`](./docs/agents/)
as specs and will be implemented under [`runtime/`](./runtime/)). The
development agents are personas Claude Code spawns to build the
product.

- Development agent definitions live in [`.claude/agents/`](./.claude/agents/).
- Slash-command workflows live in [`.claude/commands/`](./.claude/commands/).
- The loop they implement is documented in
  [`docs/agentic-workflow/`](./docs/agentic-workflow/).

The canonical loop:

```
understand → /start → /plan → /implement → /validate → /review → /update-memory
```

- **understand** — read this file, the nearest scoped `CLAUDE.md`, and
  the relevant spec(s) under `docs/`.
- **/start** — `principal-orchestrator` classifies, scopes, risk-reads,
  and routes.
- **/plan** — produce a concrete plan; wait for Wasif's approval before
  writing code. If a decision is missing, route to `product-architect`
  for an ADR first.
- **/implement** — the routed specialist(s) write code in their own
  directory; `qa-test-engineer` writes tests in parallel. Specs change
  *before* the code that implements them.
- **/validate** — run lint, type-check, tests, and safety-critical
  assertions. Report what actually ran.
- **/review** — `code-reviewer` (always) and `security-privacy-engineer`
  (when triggered). Non-approve verdicts route back to `/implement`.
- **/update-memory** — update `docs/` and nested `CLAUDE.md` for any
  contract or convention that shifted. File ADRs for reversible /
  experimental decisions.
- **/ship-check** — before any deploy, runs the §12 / secrets / audit
  / approval / rollback checklist.

Specialist routing principles:

- One specialist per directory. Cross-directory edits trigger a
  re-route through `principal-orchestrator`.
- `security-privacy-engineer` is **additive** to other reviewers, not
  alternative, for any diff touching auth, secrets, audit, retention,
  data classes, risk, approval, or prompt-injection-prone paths.
- `code-reviewer` is the last gate before "done". `/validate` and
  `/review` are not optional, even for "small" changes.
- A change that touches a contract is incomplete until
  `/update-memory` lands the spec / `CLAUDE.md` update.

When to push back:

- The request would invent an integration, scope, vendor, language, or
  framework not fixed by an accepted ADR → route to `product-architect`.
- The request would cross a §5 or §12 line → stop and surface the
  conflict.
- The request is ambiguous about scope, risk, or success criteria →
  surface assumptions explicitly before writing code.

Response discipline:

- Be terse. Lead with the routing, risk read, and assumptions, not a
  preamble.
- Cite files by path and (where useful) line.
- Report what was actually done — files touched, validation actually
  run, reviewers actually invoked — not what was intended.
