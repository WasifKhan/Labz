import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type {
  AvailableJobsResponse,
  JobListing,
  JobProviderId,
  ScoredCanonicalJob,
} from "@waz/contracts";

import type { AppConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { JobsService } from "../src/services/jobs.js";
import type { JobProvider } from "../src/providers/jobs/index.js";

/**
 * Regression coverage for board fill without relaxing hard constraints.
 *
 * The original bug: in live mode against companies whose listings are
 * mostly hybrid/on-site outside the GTA (Anthropic SF, Palantir NYC,
 * Linear EU/global), every discovered job tripped the
 * `non_gta_onsite_reject` hard reject. The rail rendered "0 open" with
 * dozens of jobs sitting in the canonical store one filter pass away.
 *
 * The current policy must explain sparse results instead of filling
 * the board with incompatible geography, stale jobs, low comp, junior
 * roles, or blocked companies.
 *
 * These tests run the ranking + filtering pipeline end-to-end via the
 * service (not the HTTP layer) so the assertions cite the kept set
 * directly.
 */

function baseConfig(): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      openaiConfigured: false,
      openaiApiKey: null,
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
      openaiTtsModel: "gpt-4o-mini-tts",
      openaiTtsVoice: "ash",
      openaiTtsFormat: "mp3",
      openaiTtsTimeoutMs: 5_000,
      openaiTtsMaxInputChars: 1000,
    },
    google: {
      configured: false,
      clientId: null,
      clientSecret: null,
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: "/tmp/waz-test-google-tokens.json",
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    audit: { bufferSize: 500 },
    approvals: { defaultTtlSeconds: 60 },
    jobs: {
      liveFetch: false,
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      greenhouseBoards: [],
      leverCompanies: [],
      ashbyOrgs: [],
      timeoutMs: 5_000,
    },
    banking: {
      provider: "none",
      institutionName: "CIBC",
      accountFilter: null,
      recentWindowDays: 14,
      timeoutMs: 10_000,
      plaid: {
        configured: false,
        clientId: null,
        clientSecret: null,
        environment: "sandbox",
        accessToken: null,
      },
    },
    applicant: {
      firstName: "Wasif",
      lastName: "K",
      email: "wasif.test@example.invalid",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
  };
}

function mkListing(overrides: Partial<JobListing>): JobListing {
  return {
    id: "greenhouse:test",
    provider: "greenhouse",
    externalId: "test",
    title: "Engineer",
    company: "Acme",
    location: "Toronto, ON",
    team: null,
    employmentType: "Full-time",
    url: "https://example.invalid/job/test",
    postedAt: new Date().toISOString(),
    summary: "",
    compensation: null,
    fixture: false,
    ...overrides,
  };
}

function mkProvider(
  id: JobProviderId,
  listings: JobListing[],
): JobProvider {
  return {
    id,
    displayName: id,
    mode: "fixture",
    liveBoardSlug: null,
    describeState: async () => ({ state: "fixture-only", notes: "test" }),
    listJobs: async () => ({
      listings,
      liveFetchUsed: false,
      fetchNote: "test",
    }),
    getJob: async () => null,
    submitApplication: async () => ({
      ok: false,
      httpStatus: null,
      endpointShape: `${id}:test`,
      reason: "Test stub.",
    }),
  };
}

function freshService(listings: JobListing[]): {
  service: JobsService;
  audit: InMemoryAuditLog;
} {
  const audit = new InMemoryAuditLog(500);
  const approvals = new InMemoryApprovalsService(60, audit);
  const db = openDatabase(":memory:");
  const service = new JobsService(baseConfig(), audit, approvals, db, {
    providers: {
      greenhouse: mkProvider("greenhouse", listings),
      lever: mkProvider("lever", []),
      ashby: mkProvider("ashby", []),
    },
  });
  return { service, audit };
}

describe("listAvailableJobs — hard constraints and fill behavior", () => {
  it("strict pass keeps GTA/Remote roles and drops distant on-site rejects", async () => {
    const gta = mkListing({
      externalId: "a",
      title: "Senior AI Engineer",
      company: "AcmeAI",
      location: "Toronto, ON",
      summary: "Build LLM-backed agents.",
      compensation: {
        display: "CAD 230k – CAD 260k",
        min: 230_000,
        max: 260_000,
        currency: "CAD",
        period: "year",
      },
    });
    const remote = mkListing({
      externalId: "b",
      title: "Staff ML Engineer",
      company: "OmegaML",
      location: "Remote · Canada",
      summary: "Recommender systems and ML platform.",
      compensation: {
        display: "CAD 230k – CAD 260k",
        min: 230_000,
        max: 260_000,
        currency: "CAD",
        period: "year",
      },
    });
    const usHybrid = mkListing({
      externalId: "c",
      title: "Senior AI Engineer",
      company: "NyceCorp",
      location: "Hybrid · New York, NY",
      summary: "Multi-agent platform work.",
    });
    const { service } = freshService([gta, remote, usHybrid]);
    const res = await service.listAvailableJobs(5);
    const titles = res.jobs.map((j: ScoredCanonicalJob) => j.title);
    assert.ok(titles.some((t) => t.includes("Senior AI Engineer at Toronto") || t === "Senior AI Engineer"), `expected the GTA row to survive; titles: ${titles.join(", ")}`);
    assert.ok(titles.includes("Staff ML Engineer"));
    assert.equal(
      res.jobs.some((j) => j.company === "NyceCorp"),
      false,
      "non-GTA hybrid must stay excluded even when the pool is sparse",
    );
    assert.ok(res.jobs.length >= 2, "GTA + Remote rows must be kept");
  });

  it("returns zero with an audit explanation when every candidate has incompatible geography", async () => {
    // Three non-GTA hybrid/on-site postings. These are hard rejects;
    // the board should explain the sparse result in logs rather than
    // making the panel appear healthy with jobs Wasif cannot work from.
    const a = mkListing({
      externalId: "a",
      title: "Staff AI Engineer",
      company: "NyceCorp",
      location: "Hybrid · New York, NY",
      summary: "Multi-agent LLM platform.",
      compensation: {
        display: "$220k – $260k",
        min: 220_000,
        max: 260_000,
        currency: "USD",
        period: "year",
      },
    });
    const b = mkListing({
      externalId: "b",
      title: "Director of AI",
      company: "WestCorp",
      location: "Hybrid · San Francisco, CA",
      summary: "Lead an AI platform team.",
      compensation: {
        display: "$260k – $310k",
        min: 260_000,
        max: 310_000,
        currency: "USD",
        period: "year",
      },
    });
    const c = mkListing({
      externalId: "c",
      title: "Principal ML Engineer",
      company: "EastCorp",
      location: "On-site · Boston, MA",
      summary: "Real-time recommendation systems.",
      compensation: {
        display: "$240k – $300k",
        min: 240_000,
        max: 300_000,
        currency: "USD",
        period: "year",
      },
    });
    const { service, audit } = freshService([a, b, c]);
    const res: AvailableJobsResponse = await service.listAvailableJobs(5);
    assert.equal(res.jobs.length, 0);
    const summaryEntry = audit
      .list({ limit: 100 })
      .entries.find(
        (e) =>
          e.actionClass === "jobs.available.read" &&
          e.target === "jobs:availability.summary",
      );
    assert.ok(summaryEntry, "expected an audit entry explaining low-result state");
    assert.equal(summaryEntry.detail?.finalJobsDisplayed, 0);
    assert.ok(summaryEntry.detail?.jobsRejectedByRanking >= 3);
  });

  it("keeps junior/intern signals as hard eligibility rejects", async () => {
    // The stronger fit policy rejects junior roles before ranking
    // fallback runs. These are engineering-adjacent, but not senior
    // enough for Wasif's current target board.
    const j1 = mkListing({
      externalId: "j1",
      title: "Junior ML Engineer",
      company: "Acme",
      location: "Remote · Canada",
      summary: "Entry-level ML role with mentorship.",
    });
    const j2 = mkListing({
      externalId: "j2",
      title: "ML Intern",
      company: "BetaLabs",
      location: "Toronto, ON",
      summary: "Intern on the ML platform team.",
    });
    const { service, audit } = freshService([j1, j2]);
    const res = await service.listAvailableJobs(5);
    assert.equal(res.jobs.length, 0, "junior rows must not surface under fallback");
    assert.ok(
      audit.list({ limit: 100 }).entries.some(
        (e) =>
          e.target === "jobs:eligibility" &&
          e.detail?.rejectedCount === 2 &&
          e.detail?.rejectedByReason?.junior_or_low_seniority >= 1,
      ),
      "junior rejection reason should be inspectable",
    );
  });

  it("filters live postings older than 30 days before ranking", async () => {
    const old = mkListing({
      externalId: "old",
      title: "Staff AI Engineer",
      company: "StaleCo",
      location: "Remote · Canada",
      postedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      summary: "Multi-agent LLM platform.",
      fixture: false,
    });
    const fresh = mkListing({
      externalId: "fresh",
      title: "Staff AI Engineer",
      company: "FreshCo",
      location: "Remote · Canada",
      postedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      summary: "Multi-agent LLM platform.",
      compensation: {
        display: "CAD 230k – CAD 260k",
        min: 230_000,
        max: 260_000,
        currency: "CAD",
        period: "year",
      },
      fixture: false,
    });
    const { service, audit } = freshService([old, fresh]);
    const res = await service.listAvailableJobs(5);
    const companies = res.jobs.map((j: ScoredCanonicalJob) => j.company);

    assert.ok(!companies.includes("StaleCo"), "stale live posting must be hidden");
    assert.ok(companies.includes("FreshCo"), "fresh live posting must stay visible");
    assert.ok(
      audit.list({ limit: 100 }).entries.some(
        (e) =>
          e.actionClass === "jobs.available.read" &&
          e.outcome === "partial" &&
          e.detail?.staleSuppressedCount === 1,
      ),
      "stale suppression should be auditable",
    );
  });
});
