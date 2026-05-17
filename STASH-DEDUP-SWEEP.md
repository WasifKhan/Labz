# Dedup & Boundary Standardization Sweep — DONE (all 13 items)

Completed across two sessions (2026-05-16 + 2026-05-17). **All 13 items landed.**
The 2 items deferred mid-sweep for MVP-WIP collision were picked up after Wasif
committed his work.

## What landed

### Slot 0 — ADRs + audits (2026-05-16)
- ADR-0027 inline amendment (delete shims, 6 import sites listed).
- ADR-0035 created (5-task `MemoryTask` registry, all default `0`).
- ADR-0036 created + Accepted (split `lib/api.ts` by domain — fetch helpers, NOT contract mirror).
- Backend `CLAUDE.md` §11 + frontend `CLAUDE.md` §12 + root `CLAUDE.md` §12 updated.

### Slot 1 — Foundations (2026-05-16)
- **Item 5 (prompts):** moved to `apps/backend/src/services/prompts/{chat,gmail-draft}.ts`. 5 import sites updated. Scoped `CLAUDE.md` added.
- **Item 13 (integrations/):** entire doc-only scaffold deleted; 4 stale references cleaned up.
- **Item 7 (test helpers):** `apps/backend/test/_helpers/` created with `app`, `config`, `db`, `google-auth-mock`, `audit`, `index`, README, 20 smoke tests.
- **Item 6 (fixtures):** `test/fixtures/README.md` added. No moves — `providers/jobs/fixtures/` verified production-consumed.
- **Bug fix:** `apps/backend/package.json` test glob quoted (was silently dropping top-level tests).

### Slot 2 — Error plumbing (2026-05-17)
- **Item 9 (central handler):** verified ALREADY DONE — zero `} catch` blocks across 19 route files; `setErrorHandler` at `server.ts:484` is the sole envelope path.
- **Item 8 (route bodies):** 3 routes migrated to `routes/_body.ts` — `approvals.ts`, `memory.ts`, `preferences.ts`.

### Slot 3 — Scope consolidation (2026-05-17)
- Verified `providers/google/scopes.ts` is already the single source of truth (185 LOC). `services/google/oauth.ts` is a consumer; `services/permissions.ts` doesn't encode scopes (action-permissions catalog, different concept).
- Cleaned up 3 inline scope-string literals: `middleware/security.ts:236-240`, `services/google/identity.ts:232,241` → all now use `hasScope(grantedScopes, GOOGLE_SCOPE_*)` constants.

### Slot 4 — Gmail-send fold (2026-05-17)
- `services/gmail-send.ts` (771 LOC) **deleted**.
- Public surface folded into canonical `services/google-mutations/gmail-send.ts` (now 1239 LOC).
- `identity.ts` aliases `gmailSend` and `mutations` to the same `GoogleMutationsService` instance — disjoint storage fields (`sendDrafts`/`gmsend-*` vs `prepares`/`gprep-*`).
- All 8 ADR-0006/0009/0030 invariants verified preserved byte-for-byte.
- Routes untouched.

### Slot 5 — Cleanup
- **Item 3 (provider registry):** `apps/backend/src/providers/registry.ts` factory created; 4 services migrated (`banking`, `health`, `phone`, `social`). ~100 lines collapsed to 4 calls.
- **Item 4 (jobs business-logic extraction, 2026-05-17 part 2):** DONE.
  - `services/jobs/canonical-identity.ts` created. Moved pure helpers out of `canonical.ts`: `normalizeText`, `normalizeCompany`, `normalizeTitle`, `bucketLocation`, `canonicalApplyUrl`, `deriveCanonicalHash`, `compensationFromSummary`, `parseAmount`, `STOP_WORDS`. `resolveUrlValid` stayed in `canonical.ts` (depends on injected `JobUrlValidator`).
  - `services/jobs/_constants.ts` created with `NON_BLOCKING_ATTEMPT_STATES`. `liveCanonicalJobIds` predicate now a one-line import.
  - `ApplicationAttemptRepository.recentAppliedCompanyCounts` (Map rollup) → `recentAppliedCompanyRows` (raw rows). Post-query normalization + Map rollup moved to `JobsService.listAvailableJobs`.
  - `DismissRulesRepository.matches` → module-level free function `matchesDismissRule`. Three call sites in `services/jobs.ts` updated.
  - `DismissRulesRepository.create` validation lifted to free function `prepareDismissRuleInput`. Repo now accepts validated input only.
  - `services/jobs/CLAUDE.md` created codifying the class+suffix convention.
  - `ApplicationAttemptRepository.claim` left as-is (wide method, low value vs splitting risk).
  - Obsolete `TEST_ONLY` test-export bag removed from `canonical.ts`.
  - Baseline + post: 705/709 (4 pre-existing `canonical-apply.test.ts` failures unchanged).

### Slot 6 — Post-ADR landings
- **Item 11 (MemoryTask):** `apps/backend/src/services/memory/_task.ts` interface added; 5 adapters (`drive-sync`, `gmail-sync`, `rollup`, `summarizer`, `embed-backfill`). Scheduler refactored 266 → 196 lines. New env vars `WAZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES` + `WAZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES` (default `0`). Docs updated.
- **Item 2 (shim delete):** `apps/backend/src/services/google.ts` + `services/google-mutations.ts` **deleted**. 19 import sites migrated (6 brief-listed + 13 deeper `src/` chain).
- **Item 10 Pass 2 (lib/api split, 2026-05-17 part 2):** Verified ALREADY DONE by Wasif's `A2+A3: reorg lib/ into util/, hooks/, appearance/ with barrels` commit. `apps/frontend/src/lib/api/` is now 17 per-domain files + `_client.ts` (single fetch boundary) + `index.ts` (48 LOC, composes the `api` object). Conforms to ADR-0036 §2 (no contract mirror; per-domain modules import types directly from `@waz/contracts`). Frontend `CLAUDE.md` §12 + `lib/CLAUDE.md` both cite ADR-0036.

## Validation

- **Typecheck:** clean (`tsc --noEmit` exit 0).
- **Tests:** 705/709 pass. 4 failures all in `canonical-apply.test.ts` — confirmed pre-existing in HEAD via `git stash` test (failed even with everything stashed). NOT from any work in this sweep.
- **Security-privacy review:** APPROVE on all 3 high-stakes refactors (Slot 3 scope consolidation, Slot 4 Gmail-fold, Slot 6 item 11 MemoryTask). No invariant violations, no audit gaps, no scope expansion.

## All 13 items closed

Nothing deferred. The original sweep brief is fully delivered.

## Files committed during this sweep

(Session 1: `af5cc4d`, `51f4aa0`. Session 2 part 1: bundled with the
shim-deletion / scope-consolidation / Gmail-fold / provider-registry /
MemoryTask landings. Session 2 part 2: Item 4 jobs extraction — ready
to commit.)
