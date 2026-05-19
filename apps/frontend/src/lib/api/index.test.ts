// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { api } from "./index";

describe("api client freshness", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("requests live data with cache disabled", async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response(
        JSON.stringify({
          service: "labz-backend",
          environment: "test",
          layers: {},
          authorizedIntegrations: [],
          requiredIntegrationsReady: true,
          missingRequired: [],
          timestamp: "2026-05-17T00:00:00.000Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await api.status();

    expect(calls[0]?.cache).toBe("no-store");
  });
});
