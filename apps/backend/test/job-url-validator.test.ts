import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { openDatabase } from "../src/db/index.js";
import {
  JobUrlValidator,
  type UrlVerdictStore,
} from "../src/services/jobs/url-validator.js";
import { SqliteUrlVerdictStore } from "../src/services/jobs/url-verdict-store.js";

/**
 * Unit coverage for the URL validator. The validator is best-effort
 * and never throws; the tests pin the cache + TTL + concurrent-call
 * + HEAD/GET fallback behavior so the frontend's optimistic-link
 * rendering can rely on a stable verdict.
 */

interface FetchCall {
  url: string;
  method?: string;
}

function makeFakeFetch(handler: (call: FetchCall) => {
  status: number;
  delayMs?: number;
}): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fakeFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const u = typeof url === "string" ? url : url.toString();
    const call: FetchCall = { url: u, method: init?.method };
    calls.push(call);
    const { status, delayMs } = handler(call);
    if (delayMs) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return new Response(null, { status });
  }) as typeof fetch;
  return { fetch: fakeFetch, calls };
}

describe("JobUrlValidator", () => {
  let now = 0;
  beforeEach(() => {
    now = 1_700_000_000_000;
  });

  it("caches a 200-OK verdict and reuses it within the TTL", async () => {
    const { fetch: fakeFetch, calls } = makeFakeFetch(() => ({ status: 200 }));
    const v = new JobUrlValidator({
      fetchImpl: fakeFetch,
      now: () => now,
      ttlMs: 60_000,
    });
    const first = await v.validate("https://jobs.example.com/posting");
    assert.equal(first, "ok");
    const second = await v.validate("https://jobs.example.com/posting");
    assert.equal(second, "ok");
    assert.equal(calls.length, 1, "second validate must hit the cache");
    assert.equal(v.peek("https://jobs.example.com/posting"), "ok");
  });

  it("re-probes once the TTL elapses", async () => {
    const { fetch: fakeFetch, calls } = makeFakeFetch(() => ({ status: 200 }));
    const v = new JobUrlValidator({
      fetchImpl: fakeFetch,
      now: () => now,
      ttlMs: 1_000,
    });
    await v.validate("https://jobs.example.com/posting");
    now += 5_000; // past TTL
    await v.validate("https://jobs.example.com/posting");
    assert.equal(calls.length, 2);
  });

  it("treats network failures as 'broken' and still caches", async () => {
    const failingFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    const v = new JobUrlValidator({ fetchImpl: failingFetch, now: () => now });
    const verdict = await v.validate("https://broken.example/posting");
    assert.equal(verdict, "broken");
    assert.equal(v.peek("https://broken.example/posting"), "broken");
  });

  it("falls back to GET when HEAD returns 405 (Method Not Allowed)", async () => {
    const { fetch: fakeFetch, calls } = makeFakeFetch((call) => ({
      status: call.method === "HEAD" ? 405 : 200,
    }));
    const v = new JobUrlValidator({ fetchImpl: fakeFetch, now: () => now });
    const verdict = await v.validate("https://strict.example/posting");
    assert.equal(verdict, "ok");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.method, "HEAD");
    assert.equal(calls[1]!.method, "GET");
  });

  it("treats 404 from both HEAD and GET as 'broken'", async () => {
    const { fetch: fakeFetch } = makeFakeFetch(() => ({ status: 404 }));
    const v = new JobUrlValidator({ fetchImpl: fakeFetch, now: () => now });
    assert.equal(await v.validate("https://gone.example/posting"), "broken");
  });

  it("dedups concurrent validate() calls for the same URL", async () => {
    const { fetch: fakeFetch, calls } = makeFakeFetch(() => ({
      status: 200,
      delayMs: 5,
    }));
    const v = new JobUrlValidator({ fetchImpl: fakeFetch, now: () => now });
    const [a, b, c] = await Promise.all([
      v.validate("https://slow.example/posting"),
      v.validate("https://slow.example/posting"),
      v.validate("https://slow.example/posting"),
    ]);
    assert.equal(a, "ok");
    assert.equal(b, "ok");
    assert.equal(c, "ok");
    assert.equal(
      calls.length,
      1,
      "concurrent calls must share a single in-flight probe",
    );
  });

  it("peek() returns 'unknown' without launching a probe", async () => {
    const { fetch: fakeFetch, calls } = makeFakeFetch(() => ({ status: 200 }));
    const v = new JobUrlValidator({ fetchImpl: fakeFetch, now: () => now });
    assert.equal(v.peek("https://unseen.example/posting"), "unknown");
    assert.equal(calls.length, 0);
  });

  it("prime() schedules a probe but does not throw on failure", async () => {
    const failingFetch = (async () => {
      throw new Error("nope");
    }) as typeof fetch;
    const v = new JobUrlValidator({ fetchImpl: failingFetch, now: () => now });
    // Should not throw, even though the underlying probe rejects.
    v.prime("https://prime.example/posting");
    // Wait a microtask + a tick for the probe to settle.
    await new Promise((r) => setImmediate(r));
    assert.equal(v.peek("https://prime.example/posting"), "broken");
  });
});

describe("JobUrlValidator — durable verdict store", () => {
  let now = 1_700_000_000_000;
  beforeEach(() => {
    now = 1_700_000_000_000;
  });

  it("persists each fresh verdict to the store and hydrates a new instance on construction", async () => {
    const persisted: Array<{ url: string; verdict: "ok" | "broken"; at: number }> = [];
    const store: UrlVerdictStore = {
      loadAll: () => persisted.slice(),
      upsert: (url, verdict, at) => {
        // Mimic the SQLite upsert: drop any prior row for the same URL.
        const idx = persisted.findIndex((r) => r.url === url);
        if (idx >= 0) persisted.splice(idx, 1);
        persisted.push({ url, verdict, at });
      },
    };
    const fakeFetch = (async () => new Response(null, { status: 200 })) as typeof fetch;
    const first = new JobUrlValidator({
      fetchImpl: fakeFetch,
      now: () => now,
      store,
    });
    await first.validate("https://hello.example/posting");
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0]!.verdict, "ok");

    // A fresh validator instance with the same store should hydrate
    // the verdict and skip the probe on the next peek.
    const second = new JobUrlValidator({
      fetchImpl: (async () => {
        throw new Error("must not be called");
      }) as typeof fetch,
      now: () => now,
      store,
    });
    assert.equal(second.peek("https://hello.example/posting"), "ok");
  });

  it("skips hydration of rows whose `at` exceeds the TTL", () => {
    const oldRow = {
      url: "https://stale.example/posting",
      verdict: "ok" as const,
      at: 1_000,
    };
    const store: UrlVerdictStore = {
      loadAll: () => [oldRow],
      upsert: () => {},
    };
    const v = new JobUrlValidator({
      now: () => 10_000_000,
      ttlMs: 60_000,
      store,
    });
    assert.equal(
      v.peek("https://stale.example/posting"),
      "unknown",
      "stale row must not appear in the hot cache",
    );
  });

  it("SqliteUrlVerdictStore round-trips through a real in-memory database", () => {
    const db = openDatabase(":memory:");
    const store = new SqliteUrlVerdictStore(db);
    store.upsert("https://round.example/posting", "ok", now);
    store.upsert("https://round.example/posting", "broken", now + 1000);
    const rows = store.loadAll();
    assert.equal(rows.length, 1, "second upsert must replace the prior row");
    assert.equal(rows[0]!.verdict, "broken");
    assert.equal(rows[0]!.at, now + 1000);
  });
});
