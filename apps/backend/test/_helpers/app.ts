import type { FastifyInstance } from "fastify";

import { buildServer } from "../../src/server.js";
import type { AppConfig } from "../../src/config.js";

import { testConfig } from "./config.js";

/**
 * In-memory Fastify app builder for tests.
 *
 * Wraps `buildServer({ config })` with two conveniences:
 *   - Defaults to the shared `testConfig()` factory so callers don't
 *     reinvent the 40-line config literal.
 *   - Calls `app.ready()` so callers can `await buildTestApp()` and
 *     start hitting `app.inject(...)` immediately.
 *
 * Returns `{ app, teardown }`. Callers MUST `await teardown()` in
 * `after(...)` — leaking Fastify instances slows the test suite and
 * holds open the in-memory SQLite handle.
 *
 * No port is ever bound. No real HTTP listener exists. All traffic
 * flows through `app.inject(...)`.
 */
export interface TestApp {
  app: FastifyInstance;
  teardown: () => Promise<void>;
}

export interface BuildTestAppOptions {
  /**
   * Full `AppConfig` to use. When omitted, `testConfig(overrides)` is
   * called with the optional `overrides` field. Passing `config` and
   * `overrides` at the same time is a usage error and throws.
   */
  config?: AppConfig;
  overrides?: Partial<AppConfig>;
}

export async function buildTestApp(
  options: BuildTestAppOptions = {},
): Promise<TestApp> {
  if (options.config && options.overrides) {
    throw new Error(
      "buildTestApp: pass either `config` or `overrides`, not both",
    );
  }
  const config = options.config ?? testConfig(options.overrides ?? {});
  const app = await buildServer({ config });
  await app.ready();
  return {
    app,
    teardown: async () => {
      await app.close();
    },
  };
}
