import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { ArbeitnowProvider } from "../src/providers/jobs/arbeitnow.js";
import type { ProviderConfig } from "../src/providers/jobs/types.js";

describe("ArbeitnowProvider", () => {
  it("maps live listings (epoch seconds, remote+location) and drops stale", async () => {
    const now = Date.now();
    const recentEpoch = Math.floor((now - 4 * 24 * 60 * 60 * 1000) / 1000);
    const staleEpoch = Math.floor((now - 60 * 24 * 60 * 60 * 1000) / 1000);
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              slug: "senior-ml-eng-acme",
              company_name: "Acme",
              title: "Senior ML Engineer",
              description: "<p>Own ranking systems.</p>",
              remote: true,
              url: "https://www.arbeitnow.com/jobs/senior-ml-eng-acme",
              tags: ["ml", "ranking"],
              job_types: ["full-time"],
              location: "Berlin",
              created_at: recentEpoch,
            },
            {
              slug: "old-role",
              company_name: "OldCo",
              title: "Old Role",
              description: "Too old.",
              remote: true,
              url: "https://www.arbeitnow.com/jobs/old-role",
              tags: [],
              job_types: [],
              location: "Remote",
              created_at: staleEpoch,
            },
            {
              // Missing slug — provider drops it.
              company_name: "BrokenCo",
              title: "Broken",
              url: "https://example.com",
              created_at: recentEpoch,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const provider = new ArbeitnowProvider({
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, true);
    assert.equal(result.listings.length, 1);
    const listing = result.listings[0]!;
    assert.equal(listing.provider, "arbeitnow");
    assert.equal(listing.externalId, "senior-ml-eng-acme");
    assert.equal(listing.title, "Senior ML Engineer");
    assert.equal(listing.company, "Acme");
    assert.equal(listing.location, "Remote - Berlin");
    assert.equal(listing.team, "ml");
    assert.equal(listing.employmentType, "full-time");
    assert.equal(listing.url, "https://www.arbeitnow.com/jobs/senior-ml-eng-acme");
    assert.equal(listing.summary, "Own ranking systems.");
    assert.equal(listing.compensation, null);
  });

  it("preserves a plain location when remote=false", async () => {
    const recentEpoch = Math.floor((Date.now() - 24 * 60 * 60 * 1000) / 1000);
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              slug: "onsite-role",
              company_name: "Acme",
              title: "Onsite Engineer",
              description: "Work onsite.",
              remote: false,
              url: "https://www.arbeitnow.com/jobs/onsite-role",
              tags: [],
              job_types: [],
              location: "Toronto",
              created_at: recentEpoch,
            },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const provider = new ArbeitnowProvider({
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    });
    const result = await provider.listJobs(10);
    assert.equal(result.listings.length, 1);
    assert.equal(result.listings[0]!.location, "Toronto");
  });

  it("returns empty + audited fetch note on upstream failure", async () => {
    const fetchImpl = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    const provider = new ArbeitnowProvider({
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
    const provider = new ArbeitnowProvider({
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
    assert.equal(outcome.endpointShape, "arbeitnow:external-apply");
  });
});
