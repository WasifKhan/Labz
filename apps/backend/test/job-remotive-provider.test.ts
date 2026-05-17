import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { RemotiveProvider } from "../src/providers/jobs/remotive.js";
import type { ProviderConfig } from "../src/providers/jobs/types.js";

describe("RemotiveProvider", () => {
  it("maps broad live listings and drops jobs older than 30 days", async () => {
    const now = Date.now();
    const recent = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
    const stale = new Date(now - 45 * 24 * 60 * 60 * 1000).toISOString();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              id: 1001,
              url: "https://remotive.com/remote-jobs/software-dev/staff-ai-engineer-1001",
              title: "Staff AI Engineer",
              company_name: "Broad AI Co",
              category: "Software Development",
              job_type: "full_time",
              publication_date: recent,
              candidate_required_location: "Worldwide",
              salary: "$250k - $320k",
              description: "<p>Build agentic LLM platform systems.</p>",
            },
            {
              id: 1002,
              url: "https://remotive.com/remote-jobs/software-dev/old-job-1002",
              title: "Old Platform Engineer",
              company_name: "Old Co",
              publication_date: stale,
              candidate_required_location: "Worldwide",
              description: "<p>Too old.</p>",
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
    const provider = new RemotiveProvider(cfg);

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, true);
    assert.equal(result.listings.length, 1);
    assert.equal(result.listings[0]!.provider, "remotive");
    assert.equal(result.listings[0]!.company, "Broad AI Co");
    assert.equal(result.listings[0]!.location, "Remote - Worldwide");
    assert.equal(result.listings[0]!.summary, "Build agentic LLM platform systems.");
    assert.deepEqual(result.listings[0]!.compensation, {
      display: "$250k - $320k",
      min: 250_000,
      max: 320_000,
      currency: "USD",
      period: "year",
    });
  });

  it("does not throw the whole refresh on upstream failure", async () => {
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
    const provider = new RemotiveProvider(cfg);

    const result = await provider.listJobs(10);

    assert.equal(result.liveFetchUsed, false);
    assert.deepEqual(result.listings, []);
    assert.match(result.fetchNote, /failed/i);
  });
});
