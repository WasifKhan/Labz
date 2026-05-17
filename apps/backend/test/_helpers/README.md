# `apps/backend/test/_helpers/`

Shared test scaffolding for the backend test suite. Created in the
2026-05-16 test-infra dedup sweep (slot 1, items 7+6).

## Why

The in-memory Fastify app builder, the OAuth-token mock, the SQLite
bootstrap, and the audit-log read helpers were reinvented across ~20+
test files. The duplication wasn't just churn — the copies had
drifted, with some test files casting `as AppConfig` to skirt fields
that newer config sections (memory, captcha, auth, weather, phone,
health, social) had introduced. This directory consolidates the
patterns into small, focused modules.

## When to use

- Writing a new backend test that needs a Fastify in-process app, a
  fresh in-memory SQLite, a fake Google token file, or audit
  assertions.

## When NOT to use

- Don't migrate existing tests "just because the helper exists" —
  that's churn and risks breaking working assertions. Migration is
  opportunistic: when you next touch a test for unrelated reasons,
  replace the local copy with the shared helper.

- Don't add a "kitchen sink" builder. Each helper has a tight
  signature; if a test needs a variant, extend the existing options
  field, do NOT add a new boolean per caller.

## Modules

| Module                  | Exports                                                                  | Purpose                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.ts`             | `testConfig(overrides?)`                                                 | Fully-typed `AppConfig` factory with safe defaults (every external integration off, `:memory:` SQLite, `nodeEnv: "test"`). Pass `overrides` for only the section you care about — everything else stays at the safe default.                  |
| `app.ts`                | `buildTestApp({ config? \| overrides? })`, `TestApp`                     | Builds a Fastify instance via `buildServer`, awaits `app.ready()`, returns `{ app, teardown }`. Teardown closes the app — callers MUST `await teardown()` in `after(...)`.                                                                    |
| `db.ts`                 | `openTestDatabase()`, `TestDatabase`                                     | Opens `openDatabase(":memory:")` and hands back a `{ db, close }` pair. Use when a test exercises a `*Repository` / `*Service` directly without spinning up a Fastify app.                                                                    |
| `google-auth-mock.ts`   | `seedConnectedTokens(opts?)`, `freshTokenDir()`                          | Writes a fake `tokens.json` to a temp directory so the OAuth service boots in `connected` state. INVENTED tokens only — `fake-access-token` / `fake-refresh-token` won't satisfy any real Google call. Caller invokes `cleanup()` in `after`. |
| `audit.ts`              | `readAudit(app)`, `findAudit`, `assertAuditContains`, `assertAuditNotContains` | `readAudit` calls `GET /api/audit?limit=...` and returns the typed `AuditEntry[]`. The assertion helpers throw descriptive errors (including what classes WERE seen) on mismatch.                                                       |
| `index.ts`              | Barrel re-export of everything above.                                    |                                                                                                                                                                                                                                               |

## Smoke tests

Each helper has at least one smoke test under `_helpers/*.test.ts`.
They live next to the helper they cover, picked up by the existing
`node --import tsx --test test/**/*.test.ts` glob.

## Usage examples

```ts
// 1. App-level smoke test
import { buildTestApp, testConfig } from "./_helpers/index.js";

const { app, teardown } = await buildTestApp();
after(async () => { await teardown(); });

const res = await app.inject({ method: "GET", url: "/health" });
```

```ts
// 2. Connected Google state without doing the OAuth dance
import {
  buildTestApp,
  seedConnectedTokens,
} from "./_helpers/index.js";

const tokens = seedConnectedTokens();
const { app, teardown } = await buildTestApp({
  overrides: {
    google: {
      configured: true,
      clientId: "test.apps.googleusercontent.com",
      clientSecret: "test-secret",
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: tokens.tokenPath,
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
      attachmentsLive: false,
    },
  },
});
after(async () => { await teardown(); tokens.cleanup(); });
```

```ts
// 3. Audit assertions after an action
import {
  readAudit,
  assertAuditContains,
} from "./_helpers/index.js";

await app.inject({ method: "POST", url: "/api/foo/bar", payload: {} });
const audits = await readAudit(app);
const row = assertAuditContains(audits, {
  actionClass: "waz.foo.bar",
  outcome: "success",
});
assert.equal(row.detail.something, "expected");
```

```ts
// 4. Direct DB / repository test, no Fastify
import { openTestDatabase } from "./_helpers/index.js";
import { ConversationService } from "../src/services/memory/conversation.js";
import { InMemoryAuditLog } from "../src/services/audit.js";

const { db, close } = openTestDatabase();
after(() => close());

const audit = new InMemoryAuditLog(200);
const conversation = new ConversationService(db, audit, 365);
```

## Fixtures

Test-only fixture data lives under `apps/backend/test/fixtures/<domain>/`.
The provider fixtures under `apps/backend/src/providers/jobs/fixtures/`
are intentionally NOT moved — they are **production-consumed** (imported
by `providers/jobs/{ashby,lever,greenhouse}.ts` as the fallback dataset
when `JOB_BOARDS_LIVE` is off). Moving them would break the build.

If you have a >50-line inline fixture in a test file, extract it to
`test/fixtures/<domain>/<name>.ts` (TypeScript so the shape is
type-checked) and import. Sub-50-line inline fixtures stay inline —
extraction below that threshold is churn.
