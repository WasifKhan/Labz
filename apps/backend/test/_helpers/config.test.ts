import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { testConfig } from "./config.js";

/**
 * Smoke tests for `testConfig()`.
 *
 * Guards against the drift that motivated this helper in the first
 * place — every `AppConfig` section must be populated with a safe
 * default, and `overrides` must replace whole sections cleanly.
 */
describe("_helpers/config testConfig", () => {
  it("returns a complete AppConfig with every section populated", () => {
    const c = testConfig();
    assert.equal(c.nodeEnv, "test");
    assert.equal(c.database.sqlitePath, ":memory:");
    assert.equal(c.llm.openaiConfigured, false);
    assert.equal(c.google.configured, false);
    assert.equal(c.google.attachmentsLive, false);
    assert.equal(c.jobs.liveFetch, false);
    assert.equal(c.jobs.submissionsAuthorized, false);
    assert.equal(c.weather.provider, "none");
    assert.equal(c.banking.provider, "none");
    assert.equal(c.phone.provider, "none");
    assert.equal(c.health.provider, "none");
    assert.equal(c.captcha.live, false);
    assert.equal(c.auth.configured, false);
    assert.equal(c.auth.devBypass, false);
    assert.equal(c.memory.extractionEnabled, false);
    assert.equal(c.memory.embeddings.enabled, false);
  });

  it("applies overrides at the section level without mutating the base", () => {
    const c1 = testConfig({ audit: { bufferSize: 99 } });
    const c2 = testConfig();
    assert.equal(c1.audit.bufferSize, 99);
    assert.equal(c2.audit.bufferSize, 500, "base must not be mutated");
  });

  it("safe-default integrations are all OFF — no live external surface", () => {
    const c = testConfig();
    // Hard-rule guard: a stale helper that defaults to `liveFetch: true`
    // would be a regression — fixture-mode is the only safe test default.
    assert.equal(c.jobs.liveFetch, false);
    assert.equal(c.jobs.submissionsAuthorized, false);
    assert.equal(c.captcha.live, false);
    assert.equal(c.google.attachmentsLive, false);
  });
});
