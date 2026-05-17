# Dedup & Boundary Standardization Sweep — DONE

Completed across two sessions (2026-05-16 + 2026-05-17). 11 of 13 original
items landed. 2 deferred per explicit collision with Wasif's MVP-WIP work.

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
- **Item 4 (jobs business-logic extraction):** DEFERRED — collides with Wasif's uncommitted MVP work in `services/jobs/*.ts`.

### Slot 6 — Post-ADR landings
- **Item 11 (MemoryTask):** `apps/backend/src/services/memory/_task.ts` interface added; 5 adapters (`drive-sync`, `gmail-sync`, `rollup`, `summarizer`, `embed-backfill`). Scheduler refactored 266 → 196 lines. New env vars `WAZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES` + `WAZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES` (default `0`). Docs updated.
- **Item 2 (shim delete):** `apps/backend/src/services/google.ts` + `services/google-mutations.ts` **deleted**. 19 import sites migrated (6 brief-listed + 13 deeper `src/` chain).
- **Item 10 Pass 2 (lib/api split):** DEFERRED — collides with Wasif's uncommitted MVP work in `apps/frontend/src/lib/api/index.ts`. Pass 1 (rename to directory + index.ts) was committed previously.

## Validation

- **Typecheck:** clean (`tsc --noEmit` exit 0).
- **Tests:** 705/709 pass. 4 failures all in `canonical-apply.test.ts` — confirmed pre-existing in HEAD via `git stash` test (failed even with everything stashed). NOT from any work in this sweep.
- **Security-privacy review:** APPROVE on all 3 high-stakes refactors (Slot 3 scope consolidation, Slot 4 Gmail-fold, Slot 6 item 11 MemoryTask). No invariant violations, no audit gaps, no scope expansion.

## Deferred items (for a future session)

Both items deferred for the same reason: Wasif had uncommitted MVP work in
overlapping files at the time of the sweep, so doing them now would create
merge-conflict risk with active development.

- **Item 4** — extract pure functions out of `services/jobs/{application-attempts,canonical,dismissed,dismiss-rules,url-verdict-store}.ts`. The audit found ~6 business-logic leaks:
  - `canonical.ts` normalization stack (`normalizeText`, `normalizeTitle`, `bucketLocation`, `deriveCanonicalHash`, `compensationFromSummary`, `resolveUrlValid`) → `services/jobs/canonical-identity.ts`.
  - `DismissRulesRepository.matches(rules, job)` → free function.
  - `ApplicationAttemptRepository.recentAppliedCompanyCounts` post-query rollup → service layer.
  - `liveCanonicalJobIds` state list → shared constants.
  - All 5 files already follow a consistent class-with-`DatabaseHandle`-constructor shape; only the leaks need fixing.

- **Item 10 Pass 2** — extract `apps/frontend/src/lib/api/index.ts` (493 LOC) into per-domain `lib/api/<domain>.ts` files per ADR-0036. `google.ts` and `jobs.ts` each their own PR per the ADR's two-pass plan; rest grouped; `health-status.ts` keeps the bundled 4 small probes.

Both items are well-scoped; the work is ready to land once Wasif's MVP work
on those files commits and any conflicts are resolved.

## Files committed during this sweep

(Session 1 already in git: `af5cc4d`, `51f4aa0`. Session 2 additions in working tree, ready to commit.)
