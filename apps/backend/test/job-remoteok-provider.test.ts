import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { RemoteOkProvider } from "../src/providers/jobs/remoteok.js";
import type { ProviderConfig } from "../src/providers/jobs/types.js";

describe("RemoteOkProvider", () => {
  it("maps broad live listings, drops the disclaimer entry, and drops stale jobs", async () => {
    const now = Date.now();
    const recent = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
    const stale = new Date(now - 45 * 24 * 60 * 60 * 1000).toISOString();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify([
          {
            // RemoteOK's first row is a legal disclaimer pseudo-entry
            // without `id` / `position` / `company`. The provider must
            // drop it before mapping.
            legal:
              "By using this API you agree to the terms of service.",
          },
          {
            id: 7777,
            slug: "head-of-ai",
            url: "https://remoteok.com/remote-jobs/7777",
            apply_url: "https://acme.example.com/careers/head-of-ai",
            position: "Head of AI",
            company: "Acme",
            tags: ["ai", "leadership"],
            date: recent,
            location: "Canada",
            salary_min: 260_000,
            salary_max: 320_000,
            description: "<p>Lead the AI org.</p>",
          },
          {
            id: 8888,
            url: "https://remoteok.com/remote-jobs/8888",
            position: "Old Engineer",
            company: "OldCo",
            date: stale,
            description: "Too old.",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    };
    const provider = new RemoteOkProvider(cfg);

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, true);
    assert.equal(result.listings.length, 1);
    const listing = result.listings[0]!;
    assert.equal(listing.provider, "remoteok");
    assert.equal(listing.externalId, "7777");
    assert.equal(listing.title, "Head of AI");
    assert.equal(listing.company, "Acme");
    assert.equal(listing.location, "Remote - Canada");
    assert.equal(listing.summary, "Lead the AI org.");
    assert.deepEqual(listing.compensation, {
      display: "$260,000 - $320,000",
      min: 260_000,
      max: 320_000,
      currency: "USD",
      period: "year",
    });
  });

  it("returns empty + audited fetch note on upstream failure", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    };
    const provider = new RemoteOkProvider(cfg);

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, false);
    assert.deepEqual(result.listings, []);
    assert.match(result.fetchNote, /failed/i);
  });

  it("never attempts submission — discovery only", async () => {
    const provider = new RemoteOkProvider({
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
    });
    const outcome = await provider.submitApplication({
      externalId: "7777",
      contact: { firstName: "", lastName: "", email: "", phone: "" },
      resume: { bytes: null, ref: null },
      coverLetter: { bytes: null, ref: null },
      customAnswers: [],
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.endpointShape, "remoteok:external-apply");
  });

  it("does not call upstream in fixture mode", async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called += 1;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    const provider = new RemoteOkProvider({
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
