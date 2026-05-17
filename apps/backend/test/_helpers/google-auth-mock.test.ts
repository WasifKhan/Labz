import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, existsSync } from "node:fs";

import { seedConnectedTokens, freshTokenDir } from "./google-auth-mock.js";

/**
 * Smoke tests for `seedConnectedTokens` and `freshTokenDir`.
 *
 * Confirms the helper writes the expected token shape, uses the
 * INVENTED token strings only (no real tokens leak into the tree),
 * and that `cleanup()` actually removes the temp directory.
 */
describe("_helpers/google-auth-mock seedConnectedTokens", () => {
  it("writes a tokens.json with the expected shape and INVENTED strings", () => {
    const tokens = seedConnectedTokens();
    try {
      assert.ok(existsSync(tokens.tokenPath));
      const raw = readFileSync(tokens.tokenPath, "utf-8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      // Shape guards. Fields that the GoogleOAuthService reads at boot.
      assert.equal(parsed.accessToken, "fake-access-token");
      assert.equal(parsed.refreshToken, "fake-refresh-token");
      assert.equal(parsed.tokenType, "Bearer");
      assert.equal(parsed.bootstrappedFromEnv, false);
      assert.equal(typeof parsed.savedAt, "number");
      assert.equal(typeof parsed.accessTokenExpiresAt, "number");
      assert.ok(
        (parsed.accessTokenExpiresAt as number) > Date.now(),
        "default expiry must be in the future",
      );
      assert.ok(
        typeof parsed.scope === "string" && parsed.scope.includes("gmail"),
      );
    } finally {
      tokens.cleanup();
    }
  });

  it("writes the token file with mode 0600", () => {
    const tokens = seedConnectedTokens();
    try {
      const mode = statSync(tokens.tokenPath).mode & 0o777;
      // Some filesystems / CI runners apply umask, but 0o600 must be
      // a subset of the actual mode bits — at minimum the file is not
      // world-readable.
      assert.equal(mode & 0o077, 0, `expected no world/group bits; got 0o${mode.toString(8)}`);
    } finally {
      tokens.cleanup();
    }
  });

  it("respects custom scope / token / expiry overrides", () => {
    const tokens = seedConnectedTokens({
      scope: "openid email",
      accessToken: "override-access",
      refreshToken: "override-refresh",
      accessTokenExpiresAt: 1700000000000,
      bootstrappedFromEnv: true,
    });
    try {
      const parsed = JSON.parse(readFileSync(tokens.tokenPath, "utf-8")) as Record<string, unknown>;
      assert.equal(parsed.scope, "openid email");
      assert.equal(parsed.accessToken, "override-access");
      assert.equal(parsed.refreshToken, "override-refresh");
      assert.equal(parsed.accessTokenExpiresAt, 1700000000000);
      assert.equal(parsed.bootstrappedFromEnv, true);
    } finally {
      tokens.cleanup();
    }
  });

  it("cleanup() removes the directory", () => {
    const tokens = seedConnectedTokens();
    assert.ok(existsSync(tokens.dir));
    tokens.cleanup();
    assert.equal(existsSync(tokens.dir), false);
  });
});

describe("_helpers/google-auth-mock freshTokenDir", () => {
  it("creates an empty temp directory without seeding a token file", () => {
    const handle = freshTokenDir();
    try {
      assert.ok(existsSync(handle.dir));
      // No tokens.json should be present.
      assert.equal(existsSync(`${handle.dir}/tokens.json`), false);
    } finally {
      handle.cleanup();
      assert.equal(existsSync(handle.dir), false);
    }
  });
});
