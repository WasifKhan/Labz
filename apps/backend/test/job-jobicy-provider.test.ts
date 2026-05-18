import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { JobicyProvider } from "../src/providers/jobs/jobicy.js";
import type { ProviderConfig } from "../src/providers/jobs/types.js";

describe("JobicyProvider", () => {
  it("maps broad live listings, parses salary range, and drops stale jobs", async () => {
    const now = Date.now();
    const recent = new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString();
    const stale = new Date(now - 60 * 24 * 60 * 60 * 1000).toISOString();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              id: 4242,
              url: "https://jobicy.com/jobs/staff-ml-acme",
              jobSlug: "staff-ml-acme",
              jobTitle: "Staff ML Engineer",
              companyName: "Acme",
              jobIndustry: ["AI", "ML"],
              jobType: ["full-time"],
              jobGeo: "North America",
              jobLevel: "Senior",
              jobExcerpt: "Own ranking + recs platform.",
              jobDescription: "<p>Own ranking + recs platform.</p>",
              pubDate: recent,
              annualSalaryMin: 230_000,
              annualSalaryMax: 290_000,
              salaryCurrency: "USD",
            },
            {
              id: 9999,
              url: "https://jobicy.com/jobs/old",
              jobTitle: "Old Role",
              companyName: "OldCo",
              pubDate: stale,
              jobDescription: "Too old.",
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
    const provider = new JobicyProvider(cfg);

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, true);
    assert.equal(result.listings.length, 1);
    const listing = result.listings[0]!;
    assert.equal(listing.provider, "jobicy");
    assert.equal(listing.externalId, "4242");
    assert.equal(listing.title, "Staff ML Engineer");
    assert.equal(listing.company, "Acme");
    assert.equal(listing.location, "Remote - North America");
    assert.equal(listing.employmentType, "full-time");
    assert.equal(listing.team, "AI");
    assert.equal(listing.url, "https://jobicy.com/jobs/staff-ml-acme");
    assert.deepEqual(listing.compensation, {
      display: "$230,000 - $290,000",
      min: 230_000,
      max: 290_000,
      currency: "USD",
      period: "year",
    });
  });

  it("survives missing salary / industry / geo without throwing", async () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              id: "abc-1",
              url: "https://jobicy.com/jobs/abc",
              jobTitle: "AI Director",
              companyName: "BetaCo",
              pubDate: recent,
              jobDescription: "Lead AI.",
            },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const provider = new JobicyProvider({
      mode: "live",
      liveBoardSlug: null,
      liveBoardSlugs: [],
      timeoutMs: 1000,
      fetchImpl,
    });
    const result = await provider.listJobs(10);
    assert.equal(result.listings.length, 1);
    assert.equal(result.listings[0]!.compensation, null);
    assert.equal(result.listings[0]!.location, "Remote");
    assert.equal(result.listings[0]!.team, null);
  });

  it("returns empty + audited fetch note on upstream failure", async () => {
    const fetchImpl = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    const provider = new JobicyProvider({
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
    const provider = new JobicyProvider({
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
    assert.equal(outcome.endpointShape, "jobicy:external-apply");
  });
});
