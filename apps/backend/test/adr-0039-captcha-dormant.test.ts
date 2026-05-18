import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

import { loadCaptcha } from "../src/config/captcha.js";

/**
 * ADR-0039 — the third-party CAPTCHA solver authorised by ADR-0019
 * Band A is dormant. `loadCaptcha` must return `live = false`
 * regardless of `CAPTCHA_SOLVER_LIVE` / provider / api key, so the
 * pipeline's `isLive()` gate always short-circuits the solver call.
 *
 * Re-enabling the solver requires a code change in `loadCaptcha`,
 * not an env flip.
 */
describe("ADR-0039 CAPTCHA solver is dormant by code", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const keys = [
    "CAPTCHA_SOLVER_LIVE",
    "CAPTCHA_SOLVER_PROVIDER",
    "CAPTCHA_SOLVER_API_KEY",
    "CAPTCHA_SOLVER_ALLOWLIST",
    "CAPTCHA_SOLVER_TIMEOUT_MS",
  ];

  before(() => {
    for (const k of keys) savedEnv[k] = process.env[k];
  });

  after(() => {
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it("returns live=false even when env is fully configured", () => {
    process.env.CAPTCHA_SOLVER_LIVE = "true";
    process.env.CAPTCHA_SOLVER_PROVIDER = "2captcha";
    process.env.CAPTCHA_SOLVER_API_KEY = "test-key";
    process.env.CAPTCHA_SOLVER_ALLOWLIST =
      "jobs.application.apply:recaptcha_v2\njobs.application.apply:hcaptcha";

    const cfg = loadCaptcha();

    assert.equal(
      cfg.live,
      false,
      "ADR-0039: solver must be dormant regardless of CAPTCHA_SOLVER_LIVE",
    );
    assert.equal(cfg.provider, "2captcha");
    assert.equal(cfg.apiKey, "test-key");
    assert.ok(cfg.allowlist.get("jobs.application.apply")?.has("hcaptcha"));
  });

  it("returns live=false when env is unset", () => {
    delete process.env.CAPTCHA_SOLVER_LIVE;
    delete process.env.CAPTCHA_SOLVER_PROVIDER;
    delete process.env.CAPTCHA_SOLVER_API_KEY;

    const cfg = loadCaptcha();

    assert.equal(cfg.live, false);
    assert.equal(cfg.provider, "none");
  });
});
