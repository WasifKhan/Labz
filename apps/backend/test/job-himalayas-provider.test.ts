import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { HimalayasProvider } from "../src/providers/jobs/himalayas.js";
import type { ProviderConfig } from "../src/providers/jobs/types.js";

describe("HimalayasProvider", () => {
  it("maps broad live listings and drops jobs older than 30 days", async () => {
    const now = Date.now();
    const recent = new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString();
    const stale = new Date(now - 60 * 24 * 60 * 60 * 1000).toISOString();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              guid: "head-of-ai-acme",
              title: "Head of AI",
              companyName: "Acme",
              applicationLink: "https://acme.example.com/careers/head-of-ai",
              pubDate: recent,
              categories: ["AI", "Leadership"],
              locationRestrictions: ["Canada", "United States"],
              description: "<p>Lead the AI org at Acme.</p>",
            },
            {
              guid: "old-eng",
              title: "Old Engineer",
              companyName: "OldCo",
              applicationLink: "https://oldco.example.com/jobs/old",
              pubDate: stale,
              description: "Too old.",
            },
            {
              // Malformed row — missing title. Provider drops it
              // instead of throwing.
              guid: "broken",
              companyName: "BrokenCo",
              applicationLink: "https://example.com/x",
              pubDate: recent,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    };
    const provider = new HimalayasProvider(cfg);

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, true);
    assert.equal(result.listings.length, 1);
    const listing = result.listings[0]!;
    assert.equal(listing.provider, "himalayas");
    assert.equal(listing.id, "himalayas:head-of-ai-acme");
    assert.equal(listing.title, "Head of AI");
    assert.equal(listing.company, "Acme");
    assert.equal(listing.location, "Remote - Canada, United States");
    assert.equal(listing.url, "https://acme.example.com/careers/head-of-ai");
    assert.equal(listing.applyUrl, listing.url);
    assert.equal(listing.summary, "Lead the AI org at Acme.");
    assert.equal(listing.compensation, null);
    assert.equal(listing.fixture, false);
  });

  it("returns empty + audited fetch note on upstream failure", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const provider = new HimalayasProvider({
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, false);
    assert.deepEqual(result.listings, []);
    assert.match(result.fetchNote, /failed/i);
  });

  it("never attempts submission — discovery only", async () => {
    const provider = new HimalayasProvider({
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
    });
    const outcome = await provider.submitApplication({
      externalId: "x",
      contact: { firstName: "", lastName: "", email: "", phone: "" },
      resume: { bytes: null, ref: null },
      coverLetter: { bytes: null, ref: null },
      customAnswers: [],
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.endpointShape, "himalayas:external-apply");
  });

  it("does not call upstream in fixture mode", async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const provider = new HimalayasProvider({
      mode: "fixture",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    });
    const result = await provider.listJobs(10);
    assert.equal(called, 0);
    assert.deepEqual(result.listings, []);
    assert.equal(result.liveFetchUsed, false);
  });
});
