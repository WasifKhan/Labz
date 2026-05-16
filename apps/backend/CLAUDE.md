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

## Allowed responsibilities

- HTTP / RPC routing and request handling.
- Authn (session validation) and authz delegation to the runtime.
- Translating client intents into runtime workflow requests.
- Returning approval handles for actions that need approval.
- Serving paginated views over memory inspection and audit-log
  queries — within the runtime's authorization decisions.

## Out of scope here

- Direct integration code → [`../../integrations/`](../../integrations/).
- Multi-step workflow orchestration → [`../../runtime/`](../../runtime/)
  (the Orchestration agent).
- Durable-memory writes — propose updates via the Personal Context
  and Memory agent.
- Cron / background workers → [`../../runtime/`](../../runtime/) +
  [`../../infrastructure/`](../../infrastructure/).

## Common mistakes to avoid

- Returning a 200 from an endpoint that executed a high-risk action
  with no approval handle in the request.
- Logging request bodies that may contain personal data, even at
  debug level.
- Embedding a "service token" string for an integration directly in
  the codebase.
- Adding an `internal` endpoint that bypasses the runtime "just for
  testing".

## Validation expectations

- Type-check, lint, unit + integration tests on every change.
- Contract tests against the shared `packages/` schemas.
- Audit-log assertions on every new external-action endpoint.
- Approval-flow assertions on every new medium- / high-risk
  endpoint.
