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
   - `/api/voice/speak` (ADR-0020, **superseded by ADR-0029** —
     default flipped to ElevenLabs via auto-detect; OpenAI is now
     the explicit fallback). Served by whichever `SpeechProvider`
     implementation the config resolver picks:
     `ElevenLabsSpeechProvider` (default when `ELEVENLABS_API_KEY` is
     set or `LABZ_TTS_PROVIDER=elevenlabs`) or `OpenAiSpeechProvider`
     (otherwise, or when `LABZ_TTS_PROVIDER=openai`). The OpenAI path
     consumes a distinct OpenAI surface (`audio.speech.create`), not
     the `LlmProvider` seam; the ElevenLabs path consumes its own
     vendor API. No silent cross-provider fallback at request time —
     a misconfigured provider returns 503 and Web Speech takes over
     on the frontend.
   - `MemoryStoreService` + `EmbeddingBackfillService` (ADR-0023)
     — semantic memory retrieval via `OpenAiEmbeddingProvider`
     on `embeddings.create`. Fourth distinct provider class. No
     route embeds user input directly; every call routes through
     `MemoryStoreService.ensureEmbedding()` /
     `EmbeddingBackfillService.run()`.
   - `ChatRouterService` (ADR pending) — two-pass chat router
     (`services/chat-router/`). Pass 1 is a structured-JSON
     classifier call via the same `LlmProvider` seam used by
     `/api/chat`; pass 2 is the existing foundation chat call,
     enriched with the router's `assistantHint`. The classifier
     never produces user-facing text and emits AT MOST ONE
     deterministic tool selection (gmail.compose preview,
     calendar.upcoming read, memory.search). Identity resolution
     ("self" → `config.applicant.email`) is server-side; the
     classifier never sees the resolved address. The router never
     sends, deletes, posts, or writes external state — Gmail send
     still routes through the ADR-0006 fresh-per-call approval
     card. `labz.chat.route` (low risk, no fresh approval) and
     each tool's underlying action class are listed in the
     permissions catalog.
   - `JobsService` optional job relevance reranker
     (`jobs.relevance.llm.score`, ADR-0037) — structured-JSON
     scoring over already-discovered public job metadata plus the
     bounded Labeeb job-search profile summary. It never sends raw
     resume text, never writes to a provider, and falls back to the
     deterministic ranker when the LLM path is unavailable.

   No other code path may import the OpenAI SDK or instantiate
   `OpenAiProvider` / `OpenAiSpeechProvider` /
   `OpenAiEmbeddingProvider`, and no other code path may instantiate
   `ElevenLabsSpeechProvider`. The chat-completion consumers
   (`/api/chat`, `/api/google/gmail/draft-suggest`, the chat
   router's pass-1 classifier, and the jobs reranker) consume the `LlmProvider` interface
   (swap point for chat); the TTS path is the only consumer of
   `OpenAiSpeechProvider` and `ElevenLabsSpeechProvider`, both
   behind the `SpeechProvider` interface (swap point for voice);
   the embeddings path is the only consumer of
   `OpenAiEmbeddingProvider`. Adding a new authorised consumer or a
   third speech provider requires a new ADR.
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
8. **AI-Labeeb identity
   ([ADR-0007](../../docs/adr/0007-labeeb-first-identity.md)).** The
   backend has one principal: real Labeeb. Labz is AI Labeeb; "Labz" is
   the casual name for AI Labeeb (ADR-0031). Pronouns and shared-
   context phrases in user-authored text ("I", "me", "my", "we",
   "our", "Labeeb", "AI Labeeb", "Labz") resolve through that identity
   frame. The chat system prompt is built per-request so it carries
   the current identity record (display name + primary email from
   `config.applicant`), direct identity examples, and the current
   Google connection state. Static prompts that omit identity are a
   regression.
9. **Missing-integration ≠ missing-fact.** A personal-fact request
   that needs an integration must return a structured *cannot-
   resolve* reason (`not-configured` / `not-connected` /
   `scope-missing` / `not-found`), not a generic 200 "I don't
   know." `/api/status` carries a `personal` layer the frontend
   uses to render the load-time error state.
10. **Google API context is pinned to Labeeb.** The Google API OAuth
    token used for Gmail / Drive / Calendar / Docs / Contacts must
    verify as `LABZ_ALLOWED_EMAIL` (`labeeb.k1112@gmail.com` locally)
    before tokens are accepted or used. Account mismatch clears the
    local token and surfaces a re-consent instruction. Startup
    Gmail/Drive memory failures must remain visible in readiness;
    chat must not silently answer personal questions from generic
    absence when those sources are empty or unavailable.
11. **Google services are split by surface (ADR-0027, amended
    2026-05-16).** The canonical entry points are
    `src/services/google/index.ts` (read surface — `identity`,
    `oauth`, `gmail-read`, `calendar-read`, `drive-read`) and
    `src/services/google-mutations/index.ts` (mutation surface —
    `gmail-send`, `calendar-mutations`, `drive-permissions`,
    `docs-edits`, `contacts-mutations`, shared `helpers`). The
    previous sibling re-export shims `src/services/google.ts` and
    `src/services/google-mutations.ts` are **deleted**; importing
    from them is a build error. Preserve the public facade method
    names and the shared identity cache when editing these
    surfaces.

    **Decomposition pattern (2026-05-17 refactor).** Subsequent
    decompositions in `apps/backend/src/services/` and
    `apps/backend/src/routes/` follow one of two equally
    acceptable shapes, picked per case:

    a. **Folder-with-`index.ts`, no sibling file** — the original
       ADR-0027 shape used by `services/google/` and
       `services/google-mutations/`. The folder's `index.ts` is
       the only public entry; there is no `<name>.ts` shim.

    b. **Sibling-file façade re-exporting from a folder** — the
       file is kept as a thin façade (one line, or a small public
       surface that delegates) and the per-domain submodules live
       in a sibling folder. Examples now in HEAD:
       `services/jobs.ts` (343-LOC shell) + `services/jobs/…`;
       `services/permissions.ts` (21-line façade) +
       `services/permissions/…`; `services/memory/store.ts`
       (181-line façade) + `services/memory/store-*.ts`;
       `services/google-mutations/helpers.ts` (17-line façade) +
       `services/google-mutations/_*-helpers.ts`;
       `services/google-mutations/attachment-stage.ts` (18-line
       façade) + `_attachment-{handle-store,limits,mime}.ts`;
       `services/google-mutations/drive-permissions.ts` (111-LOC
       shell) + `_drive-*.ts`; `services/google/drive-read.ts`
       (97-LOC shell) + `drive-read/_list-metadata.ts`,
       `_content-preview.ts`; `services/jobs/puppeteer-driver.ts`
       (11-line façade) + `puppeteer-driver/_{entry,pipeline,…}.ts`;
       `providers/google/surfaces.ts` (15-line façade) +
       `{gmail,calendar,drive,docs,people}-surface.ts`; `routes/google.ts`
       (1-line façade) + `routes/google/…`; `server.ts` (309-LOC
       composition root) + `bootstrap/…`.

    In either shape: the public symbol names exported from the
    historical path do not change, intra-module private files use
    the `_underscore.ts` prefix (Rule #14), and "folder collides
    with file" is no longer automatically resolved by deleting the
    file — it is resolved by whichever shape best serves the
    domain. The two ADR-0027 shims (`services/google.ts`,
    `services/google-mutations.ts`) remain deleted; that
    invariant is unchanged.
12. **Gmail send + draft-create may now carry user-supplied
    attachments
    ([ADR-0030](../../docs/adr/0030-gmail-attachments.md)).** Both
    `GmailPrepareSendRequest` and `GmailDraftCreateRequest` accept
    `attachments?: string[]` — opaque handle ids minted by `POST
    /api/google/gmail/attachment/upload` (multipart, one file per
    request). The handle store is process-memory only, scoped to the
    session, and gated by `LABZ_GMAIL_ATTACHMENTS_LIVE` (default
    `false` — both the upload endpoint and the `attachments` field
    return `403 attachments_not_authorized` when off). The MIME
    builder is the only consumer of the handle store; no internal
    service may mint a handle or hand bytes directly to the send
    path (ADR-0030 §3.1 single-path invariant, §7a). No new
    consumer of the LLM provider is added — this is a Gmail / MIME-
    builder change only. The §5 audit-shape table in ADR-0030 spells
    out the per-attachment metadata (`handleId`, `filename`,
    `contentType`, `size`, `sha256`) that the prepare and execute
    legs persist, satisfying rule #4 ("every external action appends
    an audit entry"). Caps (§1, §4), the MIME allowlist (§2), and
    the boot-time `assertGmailAttachmentInvariants` check (§9.1) are
    enforced unconditionally when the flag is on.

13. **Layering.** Dependency direction is one-way:
    `routes/` → `services/` → `providers/`, and
    `routes/` → `services/` → `db/`. Services may compose other
    services (e.g., `JobsService` uses `GoogleService` + the audit
    service; `ChatRouterService` uses `GmailSendService`); that is
    intentional composition, not a violation. The reverse
    directions are violations: providers MUST NOT import from
    `services/` or `routes/`; services MUST NOT import from
    `routes/`; `db/` MUST NOT import from any of the three. Each
    layer's contract is documented in its own scoped `CLAUDE.md`
    (`src/services/CLAUDE.md`, `src/providers/CLAUDE.md`,
    `src/routes/CLAUDE.md`).

14. **Naming.** Class names follow role suffixes —
    `FooService` (business logic), `FooRepository` (SQLite-backed
    read/write under `db/`), `FooStore` (in-memory or file-backed
    state), `FooProvider` (external vendor adapter), `FooDriver`
    (browser / engine adapter). Files that are intended as
    intra-module privates use the `_underscore.ts` prefix
    (`_body.ts`, `_progress.ts`, `_logger.ts`, `_fetch.ts`,
    `_browser-captcha.ts`). The underscore signals "do not import
    me from outside this folder"; cross-folder imports of an
    `_x.ts` are a code-review reject.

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
  authorized by ADR-0024 and refactored under ADR-0035 — the ONLY
  auto-running background worker authorized so far. Five tasks
  behind the uniform `MemoryTask` registry: `drive-sync`,
  `gmail-sync`, `rollup`, `summarizer`, `embed-backfill`. All
  default to `INTERVAL_MINUTES=0` (opt-in). None mutate external
  state.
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
> implemented. The `integrations/` scaffold was deleted in the
> 2026-05-16 dedup sweep; `runtime/` remains as a doc-only
> forwarding pointer. Code lands under `apps/backend/src/providers/`
> and `apps/backend/src/services/` until an ADR moves it.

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
