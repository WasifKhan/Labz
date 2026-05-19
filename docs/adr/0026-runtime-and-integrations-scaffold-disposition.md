# ADR-0026 — `runtime/` and `integrations/` scaffold disposition

- **Status:** Proposed
- **Date:** 2026-05-15
- **Owner:** product-architect

## Context

[`ADR-0001`](./0001-decisions-deferred.md) sketched a future split where
the five conceptual agents would live under a separate `runtime/`
package and third-party connector code would live under
`integrations/<name>/`. The backend (`apps/backend/`) was supposed to
be a thin HTTP layer that translated client intents into runtime
workflow requests.

Twenty-five accepted ADRs later, that split has not happened. Today
the working reality is:

- `apps/backend/src/providers/` hosts every authorised connector
  (Google OAuth + surface clients, OpenAI chat / TTS / embeddings,
  Plaid, Twilio, mobile-bridge, social and health placeholders,
  Greenhouse/Lever/Ashby).
- `apps/backend/src/services/permissions.ts` is the action catalog
  and authorize() enforcement point that ADR-0001 expected to live
  in the runtime's Identity / Permissioning agent.
- `apps/backend/src/services/audit.ts`, `services/approvals.ts`,
  `services/memory/`, `services/orchestration.ts`,
  `services/jobs/`, `services/google-mutations.ts`,
  `services/auth/` cover the responsibilities ADR-0001 expected
  to live in the runtime's Memory / Task Execution / Orchestration
  agents.
- `runtime/` and the per-integration directories (`integrations/`,
  `integrations/banking/`, `integrations/google/`) contain only
  `README.md` + `CLAUDE.md` files — no code. Their scoped
  CLAUDE.md files still instruct future agents to write *to* them.

This mismatch is itself a problem. New contributors (human or
Claude Code) are told by scoped docs to write to `runtime/` and
`integrations/<name>/`, then find empty directories. The scoped
CLAUDE.md inside `apps/backend/` still says "no direct integration
code → `integrations/`", which contradicts what the backend
actually does today.

The audit in this session enumerated several follow-ups that
depend on this question. The Phase 1 cleanup landed shared helper
modules (`routes/_body.ts`, `providers/jobs/_fetch.ts`,
`services/memory/_logger.ts`, `lib/format.ts`, `lib/mime.ts`,
`assertMemoryAllow`) inside `apps/backend/src/` and
`apps/frontend/src/lib/`. Moving them later would require yet
another disposition.

## Decision

**Adopt "Option A — Retire."** The backend is the legitimate home
for integration seams, the permissioning gate, the audit log, the
approval pipeline, durable memory, and the in-process scheduler.
The `runtime/` and `integrations/` scaffold directories are
retained as **doc-only anchors** that point readers to where the
code actually lives today, and the scoped operating rules are
brought into line.

Concretely:

1. The `runtime/` directory keeps its `README.md` + scoped
   `CLAUDE.md` as the canonical "where is the runtime today" map
   (already updated in the audit-implementation session). It
   contains no code and is not expected to.
2. The `integrations/` directory keeps its `README.md` + scoped
   `CLAUDE.md` as the canonical "specs vs implementation" map.
   Per-integration subdirectories (`integrations/banking/`,
   `integrations/google/`) keep their honest "code lives in
   apps/backend/src/providers/" READMEs.
3. `apps/backend/CLAUDE.md` § "Allowed responsibilities" and
   § "Out of scope here" describe the backend's actual role as the
   integration gateway, permissioning gate, audit writer, approval
   pipeline owner, and host of the ADR-0024 in-process memory
   scheduler. (Already landed.)
4. Future per-domain shared helpers (`routes/_body.ts`,
   `providers/jobs/_fetch.ts`, `services/memory/_logger.ts`, the
   per-domain contracts files, the per-section config loaders)
   stay where they are. No retroactive moves.
5. Adding a future "runtime as a separate process" requires a new
   ADR that explicitly supersedes this one. That ADR must spell out
   why a process boundary is worth its cost (today: zero — there is
   one user, one host, one Postgres-shaped store, and one set of
   provider seams).

This decision **does not weaken** any safety, permissioning, or
audit invariant. §5 and §12 of the root `CLAUDE.md` continue to
apply unchanged. It only resolves where the code is allowed to
live.

## Consequences

What changes as a result:

- **No structural moves.** The audit's Phase 2/3 splits (e.g.
  `google-mutations.ts` per-surface, `services/google.ts` into
  read/connection/memory-feeder, `services/jobs.ts` into
  command modules, `services/jobs/puppeteer-driver.ts` into
  driver + challenge-detect + form-fillers) all happen *under
  `apps/backend/src/`*, not in `runtime/`.
- **Docs are now consistent.** `runtime/README.md`,
  `integrations/README.md`, `integrations/banking/README.md`,
  `integrations/google/README.md`, and the scoped CLAUDE.md
  files all describe the same reality.
- **Adding a connector is well-defined.** Spec in
  `docs/integrations/<name>.md` (status Authorized via ADR), code
  in `apps/backend/src/providers/<name>/`, backend service in
  `apps/backend/src/services/<name>.ts` (or `<name>/` subdir),
  HTTP routes in `apps/backend/src/routes/<name>.ts`, action
  classes in `apps/backend/src/services/permissions.ts`. The
  Identity / Permissioning / Audit / Approval seams are already
  the right ones to consume.
- **`runtime/CLAUDE.md` is preserved** as a forwarding pointer.
  It does not authorise writing new code under `runtime/`; an
  agent doing so without first updating this ADR is wrong.
- **Downside:** the conceptual five-agent model in
  `docs/agents/` no longer maps 1:1 to top-level directories. The
  agent specs remain valid as a *responsibility map* but stop
  being a *file-layout map*. `docs/agents/CLAUDE.md` already
  states the specs describe responsibilities, not directories, so
  this is consistent.

Docs to update on accept (most already updated as part of the
audit-implementation session that proposed this ADR):

- [x] `README.md` — drop "foundation mode" framing.
- [x] `apps/backend/CLAUDE.md` — accurate "Allowed responsibilities"
      and "Out of scope here" sections.
- [x] `runtime/README.md` — honest mapping table.
- [x] `integrations/README.md`, `integrations/banking/README.md`,
      `integrations/google/README.md` — honest "code lives in the
      backend" wording.
- [x] `apps/backend/src/services/README.md` (new) — service index
      with owning ADRs.
- [x] `packages/contracts/README.md` (new) — import / section
      convention.
- [ ] Add a note to `docs/context/open-questions.md` retiring the
      "runtime as separate process" item (this ADR is the answer)
      and replacing it with "process-split would require a new
      ADR superseding ADR-0026".

## Alternatives considered

**Option B — Implement the split.** Move
`apps/backend/src/providers/google/` to `integrations/google/`,
move `apps/backend/src/services/permissions.ts` to a runtime
package, etc. Stand up a process boundary between the backend and
the runtime, with an integration gateway as the only outbound
path.

Rejected. The whole point of a runtime process split is to
support multiple consumers (other clients, multi-host, multi-
user), and Labz has none of those — root `CLAUDE.md` §1 explicitly
declares "exactly one user." A process boundary today would buy
nothing concrete and add: a new RPC layer, a new auth handshake
between processes, a new deploy unit, a new failure mode (one
side up, the other side down). Every safety property the runtime
was supposed to enforce (action catalog, audit, approvals,
revocation propagation) is already enforced by the backend
service layer; moving it doesn't strengthen any of those.

**Option C — Leave the contradiction in place.** Keep
`integrations/<name>/` and `runtime/` as aspirational scaffolds,
keep `apps/backend/CLAUDE.md` saying "no direct integration code
here", and tolerate the mismatch.

Rejected. This is the current state and it has measurable cost:
new contributors get conflicting signals and either (a) follow the
scoped CLAUDE.md and write code in the wrong place, or (b) follow
the existing-code pattern and ignore the scoped rule. Both
outcomes erode the operating context.

## Open follow-ups

- Update `docs/context/open-questions.md` to mark the "runtime as
  separate process" question Resolved (per this ADR).
- The audit's Phase 2/3 splits (`google-mutations`, `google`,
  `jobs`, `puppeteer-driver`) now land in `apps/backend/src/`
  unambiguously.
- A future ADR that wants to revive the runtime split must show
  a concrete second consumer (e.g. a mobile companion process)
  AND demonstrate that the new RPC + deploy + failure modes are
  better than the current single-process posture. Without that,
  ADR-0026 stands.
