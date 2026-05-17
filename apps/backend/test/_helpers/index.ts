/**
 * Test helpers barrel — see `_helpers/README.md` for usage.
 *
 * Re-exports the small, focused modules in this directory so callers
 * can write `import { buildTestApp, testConfig, readAudit } from
 * "./_helpers/index.js";`.
 *
 * This is a barrel only — no logic lives here.
 */

export { testConfig } from "./config.js";
export { buildTestApp, type TestApp, type BuildTestAppOptions } from "./app.js";
export { openTestDatabase, type TestDatabase } from "./db.js";
export {
  seedConnectedTokens,
  freshTokenDir,
  type SeededTokens,
  type SeedTokensOptions,
} from "./google-auth-mock.js";
export {
  readAudit,
  findAudit,
  assertAuditContains,
  assertAuditNotContains,
  type ReadAuditOptions,
} from "./audit.js";
