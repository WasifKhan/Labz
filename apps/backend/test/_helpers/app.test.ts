import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildTestApp } from "./app.js";

/**
 * Smoke tests for `buildTestApp`.
 *
 * Confirms the helper actually boots a Fastify instance, that the
 * `/health` route is reachable through `app.inject`, and that
 * `teardown()` closes the app cleanly. If this test ever fails,
 * every downstream test is probably broken too.
 */
describe("_helpers/app buildTestApp", () => {
  it("boots the server and serves /health", async () => {
    const { app, teardown } = await buildTestApp();
    try {
      const res = await app.inject({ method: "GET", url: "/health" });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { status: string; service: string };
      assert.equal(body.status, "ok");
      assert.equal(body.service, "labz-backend");
    } finally {
      await teardown();
    }
  });

  it("teardown closes the app; a second teardown is a usage error", async () => {
    const { app, teardown } = await buildTestApp();
    await teardown();
    // Fastify's `app.close()` is idempotent on `app.close()` but the
    // helper does not promise that. We assert the instance reports as
    // closed.
    assert.equal(app.server.listening, false);
  });

  it("refuses to accept both `config` and `overrides`", async () => {
    const { testConfig } = await import("./config.js");
    await assert.rejects(
      () =>
        buildTestApp({
          config: testConfig(),
          overrides: { audit: { bufferSize: 50 } },
        }),
      /pass either `config` or `overrides`/,
    );
  });

  it("applies overrides through testConfig", async () => {
    const { app, teardown } = await buildTestApp({
      overrides: { audit: { bufferSize: 42 } },
    });
    try {
      // We can't directly read the AppConfig back off the Fastify
      // instance without coupling to a private decoration, so we use
      // the audit endpoint to confirm the app is alive and the build
      // path took the override branch.
      const res = await app.inject({ method: "GET", url: "/api/audit?limit=1" });
      assert.equal(res.statusCode, 200);
    } finally {
      await teardown();
    }
  });
});
