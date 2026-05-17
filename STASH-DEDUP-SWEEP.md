# Stash — Deduplication & Boundary Standardization Sweep

Paused 2026-05-16 mid-flight at Slot 2. Resume with `/start` and reference
this file. The original 13-item brief is in conversation history; the
classification, decisions, and progress below are the durable record.

## Decisions already locked

| Item | Decision |
|------|----------|
| 2 (shims) | Delete `services/google.ts` + `services/google-mutations.ts`. ADR-0027 amended (`docs/adr/0027-google-service-decomposition.md` inline amendment 2026-05-16). |
| 4 (jobs repos) | NOT a class-vs-function refactor — orchestrator was wrong, all 5 files are already classes with a consistent shape. Real work is extracting business-logic leaks (canonical-identity.ts, matchesDismissRule, state-policy lists). |
| 5 (prompts) | `services/prompts/<name>.ts` — DONE in Slot 1. |
| 10 (FE api) | NOT a 1:1 contract mirror (zero drift, premature abstraction). Split monolithic `lib/api.ts` into `lib/api/<domain>.ts` fetch-helper files. ADR-0036 created (`docs/adr/0036-frontend-api-helper-split.md`), Accepted. Two-pass migration; `google.ts` + `jobs.ts` each own PR, rest grouped; `health-status.ts` bundled. |
| 11 (MemoryTask) | New ADR-0035 (`docs/adr/0035-scheduled-memory-tasks-unified.md`). All 5 tasks default `INTERVAL_MINUTES=0` (Wasif confirmed against original "schedule both by default" answer). |
| 13 (integrations/) | Deleted. DONE in Slot 1. |

## What's already landed (in working tree, uncommitted)

### Slot 0 (ADRs + audits)
- `docs/adr/0027-google-service-decomposition.md` — inline amendment, lists 6 import sites to migrate.
- `docs/adr/0035-scheduled-memory-tasks-unified.md` — new, defines `MemoryTask` interface, all defaults 0.
- `docs/adr/0036-frontend-api-helper-split.md` — new, Accepted.
- `apps/backend/CLAUDE.md` §11 updated (shim guarantee removed; folder-with-index.ts rule codified).
- `apps/frontend/CLAUDE.md` §12 updated (allow `lib/api/<domain>.ts` directory shape).
- Root `CLAUDE.md` §12 affirmative-auth bullet updated to reflect 5 scheduled tasks + ADR-0035.

### Slot 1 (foundations)
- **Item 5 (prompts):** `services/chat.system-prompt.ts` → `services/prompts/chat.ts`; `services/gmail-draft.system-prompt.ts` → `services/prompts/gmail-draft.ts`. 5 import sites updated. `services/prompts/CLAUDE.md` created. `services/README.md` + `apps/backend/README.md` repointed.
- **Item 13 (integrations/):** Entire `integrations/` tree deleted (doc-only scaffold). Stale refs cleaned in root `README.md`, `.claude/agents/integration-engineer.md`, `docs/context/open-questions.md`, `apps/backend/CLAUDE.md`. Historical ADRs intentionally NOT touched.
- **Item 7 (test helpers):** `apps/backend/test/_helpers/` created with `app.ts`, `config.ts`, `db.ts`, `google-auth-mock.ts`, `audit.ts`, `index.ts`, `README.md`, + 5 smoke test files (20 tests). No existing tests migrated (opportunistic).
- **Item 6 (fixtures):** `apps/backend/test/fixtures/README.md` created. **No fixtures moved** — `providers/jobs/fixtures/{ashby,lever,greenhouse}.ts` verified production-consumed at runtime (imported by `src/providers/jobs/*.ts` as the `JOB_BOARDS_LIVE=false` dataset); moving them would break the build. Frontend `components/approvals/fixtures.ts` out of scope.
- **Bug fix:** `apps/backend/package.json` `test` script glob quoted. Was silently dropping top-level `test/*.test.ts` files; now picks up all 683 tests.

### Slot 1 validation
- `npm run typecheck` clean.
- `npm test`: **683/683 pass** (663 baseline + 20 new helper smoke).

## What remains — resume order

Use the TaskList state. Tasks 1–6 completed. Remaining:

### Task 7 — Slot 2: error plumbing (items 9 → 8) — HIGH-STAKES
**Status:** pending (agent was started then killed before any code edits — no partial state).

**Item 9 first (single Fastify error handler):**
- Verify the existing `setErrorHandler` at `apps/backend/src/server.ts:484` produces the right envelope for every `AppError` code.
- List every route file with hand-rolled try/catch that converts to envelope.
- Migrate routes one-by-one. Routes whose catch does *more* than envelope conversion (custom audit, retry, fallback) stay.
- **Invariants that must hold (all critical):**
  - ADR-0022 auth gate: 401/403 envelopes + `waz.auth.request.rejected` audit unchanged.
  - ADR-0009 approval: 403 envelopes + audit unchanged.
  - ADR-0030 attachments: 400/409/410/413 envelopes + audit unchanged.
  - Rate limits: 429 + `Retry-After` header.
  - CORS preflight not eaten by handler.
  - zod validation error shape unchanged.
- **Mandatory:** security-privacy-engineer review after backend-engineer.

**Item 8 second (route bodies on `routes/_body.ts`):**
- Only after item 9 is green + reviewed.
- Audit every route file; replace hand-rolled JSON parsing with `_body.ts` helpers.

### Task 8 — Slot 3: scope consolidation (item 12) — HIGH-STAKES
- Three places encode Google OAuth scope knowledge: `services/google/oauth.ts`, `providers/google/scopes.ts`, `services/permissions.ts`. Pick ONE source. The other two re-export from it.
- **Constraint:** must NOT widen ADR-0009 scope universe. `GOOGLE_REQUESTED_SCOPES` stays the single source of truth.
- **Mandatory:** security-privacy-engineer review.

### Task 9 — Slot 4: Gmail-send fold (item 1) — HIGH-STAKES
- `services/gmail-send.ts` (771 LOC) vs `services/google-mutations/gmail-send.ts` (651 LOC). Pick canonical post-ADR-0030 surface; fold + delete loser.
- **Constraint:** preserve byte-for-byte:
  - ADR-0030 §3.1 single-path invariant.
  - Attachment audit shape (filename, content type, size, sha256 prefix).
  - MIME allowlist.
  - Fresh-per-call approval (ADR-0006 §2).
- **Mandatory:** security-privacy-engineer review.

### Task 10 — Slot 5: cleanup (item 4 + item 3)
- **Item 4 (jobs repos — Option 3):** Extract pure functions out of repository classes. Specifically:
  - Move `canonical.ts` normalization stack (`normalizeText`, `normalizeTitle`, `bucketLocation`, `deriveCanonicalHash`, `compensationFromSummary`, `resolveUrlValid`) to `services/jobs/canonical-identity.ts`.
  - Move `DismissRulesRepository.matches(rules, job)` to a free function.
  - Move `ApplicationAttemptRepository.recentAppliedCompanyCounts`'s post-query rollup to service layer (SQL stays in repo).
  - Move state-policy lists (e.g., `liveCanonicalJobIds`'s state set) to shared constants.
  - Codify existing class+suffix convention in `services/jobs/CLAUDE.md`.
- **Item 3 (provider registry factory):** Lift mock/real pattern from `providers/{health,social,banking,phone}` into `createProviderRegistry<T>({ mock, real, isLive })`.

### Task 11 — Slot 6: post-ADR landings (items 11, 2, 10)
- **Item 11 (MemoryTask interface):** Implement per ADR-0035. Single `MemoryTask` interface (`name`, `intervalEnvKey`, `run(ctx)`). Re-implement drive-sync, gmail-sync, rollup, summarizer, embed-backfill against it. `MemoryScheduler` stops knowing individual task wiring. All 5 default `INTERVAL_MINUTES=0`. Add `WAZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES` + `WAZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES` to `.env.example`. Update `apps/backend/CLAUDE.md` + `docs/memory/memory-architecture.md` per ADR-0035 Consequences.
- **Item 2 (delete shims):** Delete `apps/backend/src/services/google.ts` + `services/google-mutations.ts`. Migrate the 6 import sites listed in ADR-0027 amendment (server.ts:37 + 5 test files).
- **Item 10 (lib/api.ts split):** Per ADR-0036 two-pass plan. Pass 1: rename `lib/api.ts` → `lib/api/index.ts`, working tree already shows partial Pass-1 state (untracked `lib/api/*.ts` files exist but their provenance is unclear — verify before continuing). Pass 2: extract per-domain (`google.ts` + `jobs.ts` each own PR, rest grouped). Update `apps/frontend/src/lib/CLAUDE.md` per ADR-0036 Consequences.

## Working-tree notes for resume

`git status --short` at stash time shows:
- **Modified** (some pre-existing, some from Slot 0–1): `apps/backend/package.json`, `apps/backend/src/config/loaders.ts`, `apps/backend/src/config/redactors.ts`, `apps/backend/src/services/permissions.ts`, `apps/frontend/src/lib/api/index.ts`.
- **Untracked from Slot 0–1 work**: `apps/backend/test/_helpers/*`, `apps/backend/test/fixtures/`.
- **Untracked of UNCLEAR provenance** (verify before resuming Slot 6 item 10): `apps/frontend/src/lib/api/{_client,approvals,auth,banking,chat,context,conversations,google,health-metrics,health-status,jobs,memory,people,phone,preferences,social,voice}.ts` — these look like a Pass-1 / Pass-2 split that landed but ADR-0036 was supposed to be Accepted without code edits. Audit before continuing.
- **Untracked, unrelated**: `apps/backend/src/config/{auth,captcha}.ts`, `apps/backend/src/services/google-mutations/_shared-helpers.ts`, `apps/backend/src/services/permissions/` — provenance unclear; likely pre-existing.

## Hard constraints on resume

1. Tasks 7, 8, 9 are all high-stakes — backend-engineer + **mandatory** security-privacy-engineer review on each.
2. `npm run typecheck` + `npm test` must stay green between slots.
3. No new ADRs needed for tasks 7–11 — all the contract work is done.
4. Wasif's directive in this run: "minimize confirmations, use best reasoning, only stop if truly ambiguous and functionality-changing."
