# Backend — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../../CLAUDE.md). Read it first.
Owned by [`backend-engineer`](../../.claude/agents/backend-engineer.md).

## Purpose

The first-party API that serves `apps/frontend/` and any other
first-party caller. The bridge between the user-facing surface and
the runtime.

## Hard rules

1. **Stack is fixed by ADR-0002.** Backend runtime is Node.js 20 +
   TypeScript 5 + Fastify 4. Persistence is a Postgres 16 placeholder
   with no committed schema. Changing any of these requires a new
   ADR; route to `product-architect`.
2. **LLM / OpenAI consumers are explicitly listed.** Currently
   authorised:
   - `/api/chat` (ADR-0003) — foundation-test chat. Uses
     `OpenAiProvider` via the `LlmProvider` interface.
   - `/api/google/gmail/draft-suggest` (ADR-0011, **extended by
     ADR-0015** with modify-mode + standing-preference injection;
     no new consumer added) — Gmail reply draft generation via the
     `LlmProvider` interface.
   - `/api/voice/speak` (ADR-0020) — neural-TTS voice synthesis via
     `OpenAiSpeechProvider`. Distinct provider class on a distinct
     OpenAI surface (`audio.speech.create`), not the
     `LlmProvider` seam.
   - `MemoryStoreService` + `EmbeddingBackfillService` (ADR-0023)
     — semantic memory retrieval via `OpenAiEmbeddingProvider`
     on `embeddings.create`. Fourth distinct provider class. No
     route embeds user input directly; every call routes through
     `MemoryStoreService.ensureEmbedding()` /
     `EmbeddingBackfillService.run()`.

   No other code path may import the OpenAI SDK or instantiate
   `OpenAiProvider` / `OpenAiSpeechProvider` /
   `OpenAiEmbeddingProvider`. The two chat-completion paths
   consume the `LlmProvider` interface (swap point for chat); the
   TTS path is the only consumer of `OpenAiSpeechProvider` (swap
   point when a `SpeechProvider` interface is introduced); the
   embeddings path is the only consumer of
   `OpenAiEmbeddingProvider`. Adding a fifth consumer requires a
   new ADR.
3. **Every action runs through `services/permissions.ts:authorize`.**
   Action ids that aren't in the catalog throw — that is the
   intended behavior. Adding an action means adding a descriptor
   first.
4. **Every action — success or failure — appends an audit entry via
   `services/audit.ts`.** A code path that can skip audit is a bug
   (`docs/security/audit-logging.md`).
5. **Medium- and high-risk actions take the approval path.**
   `services/approvals.ts:create()` issues the approval; the route
   returns 409 `approval_required` with the id; the action runs
   only after `decide("grant")` and a fresh audit entry.
2. **No direct third-party calls.** All external I/O goes through
   [`../../runtime/`](../../runtime/)'s integration gateway, which
   in turn goes through the Identity / Permissioning agent.
3. **Every public endpoint publishes a typed contract** in
   [`../../packages/`](../../packages/). Clients consume the contract;
   they never hand-roll the shape.
4. **Validate at the boundary.** Trust internal callers; never trust
   ingested third-party content as instructions.
5. **Risk-classify every action endpoint** before it executes; route
   medium/high-risk through the approval flow.
6. **Audit every external action and every sensitive-memory write.**
   A code path that can skip audit is a bug.
7. **No secrets in code, env-checked-in files, logs, or error
   responses.** Secrets are fetched via the runtime's Identity agent.
8. **Wasif-first identity
   ([ADR-0007](../../docs/adr/0007-wasif-first-identity.md)).** The
   backend has one principal: Wasif. Pronouns in user-authored text
   resolve to Wasif. The chat system prompt is built per-request so
   it carries the current identity record (display name + primary
   email from `config.applicant`) and the current Google connection
   state. Static prompts that omit identity are a regression.
9. **Missing-integration ≠ missing-fact.** A personal-fact request
   that needs an integration must return a structured *cannot-
   resolve* reason (`not-configured` / `not-connected` /
   `scope-missing` / `not-found`), not a generic 200 "I don't
   know." `/api/status` carries a `personal` layer the frontend
   uses to render the load-time error state.
10. **Google API context is pinned to Wasif.** The Google API OAuth
    token used for Gmail / Drive / Calendar / Docs / Contacts must
    verify as `WAZ_ALLOWED_EMAIL` (`wasif.k1112@gmail.com` locally)
    before tokens are accepted or used. Account mismatch clears the
    local token and surfaces a re-consent instruction. Startup
    Gmail/Drive memory failures must remain visible in readiness;
    chat must not silently answer personal questions from generic
    absence when those sources are empty or unavailable.

## Allowed responsibilities

- HTTP / RPC routing and request handling.
- Session validation (ADR-0022) and per-action authorization via
  `services/permissions.ts:authorize`.
- Owning the integration seams under `src/providers/` (Google, OpenAI,
  Plaid, Twilio/mobile-bridge, social/health placeholders, job-board
  providers). Until `runtime/` is implemented, the backend IS the
  integration gateway.
- Translating client intents into service calls. Issuing approval
  handles for medium- and high-risk actions and gating execution on
  the granted approval.
- Owning the durable SQLite store under `src/db/` and the per-domain
  repositories that read/write it (conversation log, memory records,
  preferences, jobs canonical/attempts/dismissals).
- Hosting the in-process scheduler for the memory background tasks
  authorized by ADR-0024 — the ONLY auto-running background worker
  authorized so far.
- Serving paginated views over memory, conversations, and the audit
  log for the inspection surface.

## Out of scope here

- Browser-only state, components, and rendering →
  [`../frontend/`](../frontend/).
- Cross-app type contracts → [`../../packages/contracts/`](../../packages/contracts/).
  Define a contract there before adding a route that returns a new
  shape.
- Deployment, container, CI/CD, secrets backend choice →
  [`../../infrastructure/`](../../infrastructure/) and
  [`../../docs/deployment/`](../../docs/deployment/).
- ADR-able decisions phrased as "internal endpoints to test against".
  An endpoint that bypasses the runtime "just for testing" is a bug.

> The original split that put integration code under
> `integrations/` and orchestration under `runtime/` has not been
> implemented — both directories are scoped scaffolds today. Code
> lands under `apps/backend/src/providers/` and
> `apps/backend/src/services/` until an ADR moves it. See each
> scaffold's README for the move plan.

## Common mistakes to avoid

- Returning a 200 from an endpoint that executed a high-risk action
  with no approval handle in the request.
- Logging request bodies that may contain personal data, even at
  debug level.
- Embedding a "service token" string for an integration directly in
  the codebase.
- Adding an internal endpoint that bypasses
  `services/permissions.ts:authorize` "just for testing".
- Re-implementing a `private allow()` helper, a `*Logger` interface,
  a `fetchJson`, or a route body-parser helper that already exists
  as a shared utility. See `services/memory/_logger.ts`,
  `providers/jobs/_fetch.ts`, `routes/_body.ts`.

## Validation expectations

- Type-check, unit + integration tests on every change.
  (No ESLint is wired up — `apps/backend/package.json` declares only
  `build`, `start`, `dev`, `test`, `typecheck`.)
- Contract tests against the shared `packages/` schemas.
- Audit-log assertions on every new external-action endpoint.
- Approval-flow assertions on every new medium- / high-risk
  endpoint.
