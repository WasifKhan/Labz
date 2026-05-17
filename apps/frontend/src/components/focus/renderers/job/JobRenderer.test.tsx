// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { CanonicalJob } from "@waz/contracts";

import { TEST_ONLY } from "./JobRenderer";

/**
 * Unit tests for the URL + sample-job helpers used by the Focus
 * Panel's job detail view. These guard two product invariants:
 *
 *   1. Provider names (Greenhouse / Lever / Ashby) and the
 *      historical "Fixture" tag are not user-facing data. The
 *      detail view derives a single `isSample` boolean; the
 *      renderer never branches on provider id.
 *
 *   2. External posting links are validated before they reach the
 *      user. A 404 is still a 404 — we cannot promise the link
 *      resolves — but we promise we never render an obviously-broken
 *      URL (relative path, javascript:, malformed string) and we
 *      promise we never render an external link for a sample job
 *      whose source URLs are placeholders against invented org
 *      slugs.
 */

const { isSampleJob, pickExternalPostingUrl, isSafeHttpsUrl } = TEST_ONLY;

function makeCanonical(overrides: Partial<CanonicalJob> = {}): CanonicalJob {
  return {
    id: "cj-test",
    canonicalHash: "deadbeef",
    title: "Backend Engineer",
    company: "Test Co",
    location: "Remote",
    remote: true,
    team: null,
    employmentType: null,
    compensation: null,
    summary: "A test posting.",
    sources: [],
    primaryProvider: "lever",
    primaryUrl: "https://example.com/jobs/test",
    postedAt: null,
    discoveredAt: "2026-05-14T00:00:00Z",
    updatedAt: "2026-05-14T00:00:00Z",
    ...overrides,
  };
}

describe("isSafeHttpsUrl", () => {
  it("accepts https and http absolute URLs", () => {
    expect(isSafeHttpsUrl("https://jobs.example.com/abc")).toBe(true);
    expect(isSafeHttpsUrl("http://example.com")).toBe(true);
  });

  it("rejects null, empty, relative paths, javascript:, and malformed input", () => {
    expect(isSafeHttpsUrl(null)).toBe(false);
    expect(isSafeHttpsUrl(undefined)).toBe(false);
    expect(isSafeHttpsUrl("")).toBe(false);
    expect(isSafeHttpsUrl("/local/path")).toBe(false);
    expect(isSafeHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpsUrl("data:text/html,xss")).toBe(false);
    expect(isSafeHttpsUrl("not a url")).toBe(false);
  });
});

describe("isSampleJob", () => {
  it("returns false when sources is empty", () => {
    expect(isSampleJob(makeCanonical({ sources: [] }))).toBe(false);
  });

  it("returns true when every source is a fixture", () => {
    const j = makeCanonical({
      sources: [
        {
          provider: "lever",
          externalId: "lv-1",
          jobId: "lever:lv-1",
          url: "https://jobs.lever.co/bogus/lv-1",
          fixture: true,
          applyUrl: null,
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(isSampleJob(j)).toBe(true);
  });

  it("returns false when at least one source is live (non-fixture)", () => {
    const j = makeCanonical({
      sources: [
        {
          provider: "lever",
          externalId: "lv-1",
          jobId: "lever:lv-1",
          url: "https://jobs.lever.co/bogus/lv-1",
          fixture: true,
          applyUrl: null,
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
        {
          provider: "greenhouse",
          externalId: "gh-1",
          jobId: "greenhouse:gh-1",
          url: "https://boards.greenhouse.io/real/jobs/gh-1",
          fixture: false,
          applyUrl: "https://boards.greenhouse.io/real/jobs/gh-1",
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(isSampleJob(j)).toBe(false);
  });
});

describe("pickExternalPostingUrl", () => {
  it("returns null when the job is fixture-only", () => {
    const j = makeCanonical({
      primaryUrl: "https://jobs.lever.co/bogus/lv-1",
      sources: [
        {
          provider: "lever",
          externalId: "lv-1",
          jobId: "lever:lv-1",
          url: "https://jobs.lever.co/bogus/lv-1",
          fixture: true,
          applyUrl: null,
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(pickExternalPostingUrl(j)).toBeNull();
  });

  it("prefers the canonical applyUrl from a live source", () => {
    const j = makeCanonical({
      primaryUrl: "https://boards.greenhouse.io/real/jobs/gh-1",
      sources: [
        {
          provider: "greenhouse",
          externalId: "gh-1",
          jobId: "greenhouse:gh-1",
          url: "https://boards.greenhouse.io/real/jobs/gh-1",
          fixture: false,
          applyUrl: "https://boards.greenhouse.io/real/jobs/gh-1?apply=true",
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(pickExternalPostingUrl(j)).toBe(
      "https://boards.greenhouse.io/real/jobs/gh-1?apply=true",
    );
  });

  it("falls back to source.url when applyUrl is missing", () => {
    const j = makeCanonical({
      primaryUrl: "https://boards.greenhouse.io/real/jobs/gh-1",
      sources: [
        {
          provider: "greenhouse",
          externalId: "gh-1",
          jobId: "greenhouse:gh-1",
          url: "https://boards.greenhouse.io/real/jobs/gh-1",
          fixture: false,
          applyUrl: null,
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(pickExternalPostingUrl(j)).toBe(
      "https://boards.greenhouse.io/real/jobs/gh-1",
    );
  });

  it("returns null when only a malformed URL is available", () => {
    const j = makeCanonical({
      primaryUrl: "not a url",
      sources: [
        {
          provider: "lever",
          externalId: "lv-1",
          jobId: "lever:lv-1",
          url: "not a url",
          fixture: false,
          applyUrl: "javascript:alert(1)",
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(pickExternalPostingUrl(j)).toBeNull();
  });

  it("skips live sources whose backend probe marked the URL broken", () => {
    const j = makeCanonical({
      primaryUrl: "https://primary.example/posting-1",
      sources: [
        {
          provider: "lever",
          externalId: "lv-broken",
          jobId: "lever:lv-broken",
          url: "https://jobs.example.com/broken-posting",
          fixture: false,
          applyUrl: "https://jobs.example.com/broken-posting",
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: false,
        },
      ],
    });
    // No source remains reachable AND the primary URL falls through
    // the same liveSources gate, so the link must be suppressed.
    expect(pickExternalPostingUrl(j)).toBeNull();
  });

  it("picks the first source whose backend probe marked the URL reachable", () => {
    const j = makeCanonical({
      primaryUrl: "https://primary.example/posting-1",
      sources: [
        {
          provider: "lever",
          externalId: "lv-broken",
          jobId: "lever:lv-broken",
          url: "https://jobs.example.com/broken",
          fixture: false,
          applyUrl: "https://jobs.example.com/broken",
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: false,
        },
        {
          provider: "greenhouse",
          externalId: "gh-ok",
          jobId: "greenhouse:gh-ok",
          url: "https://boards.example.com/gh-ok",
          fixture: false,
          applyUrl: null,
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: true,
        },
      ],
    });
    expect(pickExternalPostingUrl(j)).toBe(
      "https://boards.example.com/gh-ok",
    );
  });

  it("renders unchecked (urlValid===null) sources optimistically", () => {
    const j = makeCanonical({
      sources: [
        {
          provider: "ashby",
          externalId: "ash-1",
          jobId: "ashby:ash-1",
          url: "https://jobs.ashbyhq.com/real/ash-1",
          fixture: false,
          applyUrl: null,
          firstSeenAt: "x",
          lastSeenAt: "x",
          urlValid: null,
        },
      ],
    });
    expect(pickExternalPostingUrl(j)).toBe(
      "https://jobs.ashbyhq.com/real/ash-1",
    );
  });
});
