import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * Smoke tests for the job-boards integration foundation (ADR-0005).
 *
 * Every test runs in fixture-only mode — no provider live-fetch ever
 * leaves the process. Submission MUST never produce a "submitted":true
 * response in this slice, regardless of approval state, per root
 * CLAUDE.md §12.
 */

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null },
    llm: {
      openaiConfigured: false,
      openaiApiKey: null,
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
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
    audit: { bufferSize: 200 },
    approvals: { defaultTtlSeconds: 60 },
    jobs: {
      liveFetch: false,
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      timeoutMs: 1_000,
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
      firstName: "Sample",
      lastName: "Applicant",
      email: "sample.applicant@example.invalid",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
    ...overrides,
  };
}

async function freshServer(): Promise<FastifyInstance> {
  const app = await buildServer({ config: testConfig() });
  await app.ready();
  return app;
}

const VALID_PREP_BODY = (jobId: string) => ({
  jobId,
  contact: {
    firstName: "Sample",
    lastName: "Applicant",
    email: "sample.applicant@example.invalid",
    phone: null,
    location: "Remote",
    linkedinUrl: null,
    portfolioUrl: null,
    githubUrl: null,
  },
  resume: {
    id: "fixture-resume",
    source: "local-fixture",
    name: "Resume-sample.pdf",
    mimeType: "application/pdf",
    webViewLink: null,
  },
  coverLetter: null,
  workAuthorization: "decline-to-state",
  preferredLocation: null,
  customAnswers: [],
  source: "waz-dry-run",
  referral: null,
  eeo: null,
  consent: { reviewed: true, authorizesSubmission: true },
});

describe("GET /api/jobs/status", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("reports all three providers in fixture-only mode by default", async () => {
    const res = await app.inject({ method: "GET", url: "/api/jobs/status" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      providers: Array<{ id: string; state: string; mode: string; submissionsAuthorized: boolean }>;
      anyReady: boolean;
    };
    const ids = body.providers.map((p) => p.id).sort();
    assert.deepEqual(ids, ["ashby", "greenhouse", "lever"]);
    for (const p of body.providers) {
      assert.equal(p.mode, "fixture", `${p.id} must be fixture mode in tests`);
      assert.equal(p.state, "fixture-only", `${p.id} must report fixture-only`);
      assert.equal(p.submissionsAuthorized, false, "submissions are never authorized");
    }
    assert.ok(body.anyReady, "fixture-only counts as ready for listings");
  });
});

describe("GET /api/jobs/listings", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("returns one fixture listing per provider for the home page", async () => {
    const res = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      listings: Array<{ id: string; provider: string; fixture: boolean; url: string }>;
      liveFetchUsed: boolean;
    };
    assert.equal(body.liveFetchUsed, false);
    assert.equal(body.listings.length, 3);
    const providers = body.listings.map((l) => l.provider).sort();
    assert.deepEqual(providers, ["ashby", "greenhouse", "lever"]);
    for (const l of body.listings) {
      assert.equal(l.fixture, true, `${l.id} must be a fixture listing`);
      assert.ok(l.url.startsWith("https://"), "every listing must have a public URL");
    }
  });
});

describe("GET /api/jobs/:id", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("returns detail for a known fixture job", async () => {
    const listings = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    const first = (listings.json() as { listings: Array<{ id: string }> }).listings[0]!;
    const res = await app.inject({
      method: "GET",
      url: `/api/jobs/${encodeURIComponent(first.id)}`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { job: { id: string; descriptionMarkdown: string; customQuestions: unknown[] } };
    assert.equal(body.job.id, first.id);
    assert.ok(body.job.descriptionMarkdown.length > 0);
    assert.ok(Array.isArray(body.job.customQuestions));
  });

  it("404s on a malformed id", async () => {
    const res = await app.inject({ method: "GET", url: "/api/jobs/greenhouse:does-not-exist" });
    assert.equal(res.statusCode, 404);
  });

  it("400s on a provider that does not exist", async () => {
    const res = await app.inject({ method: "GET", url: "/api/jobs/bogus:abc" });
    assert.equal(res.statusCode, 400);
  });
});

describe("POST /api/jobs/applications/prepare", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("prepares an application in dummy mode and emits an audit entry", async () => {
    const listings = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    const jobId = (listings.json() as { listings: Array<{ id: string }> }).listings[0]!.id;
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs/applications/prepare",
      payload: VALID_PREP_BODY(jobId),
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      package: { id: string; state: string; dummyMode: boolean; provider: string };
      warnings: string[];
    };
    assert.equal(body.package.state, "prepared");
    assert.equal(body.package.dummyMode, true, "submissions never authorized → dummy");
    assert.equal(typeof body.package.id, "string");

    const audit = await app.inject({ method: "GET", url: "/api/audit" });
    const auditBody = audit.json() as {
      entries: Array<{ actionClass: string; outcome: string }>;
    };
    assert.ok(
      auditBody.entries.some((e) => e.actionClass === "jobs.application.prepare"),
      "must record an audit entry for application preparation",
    );
  });

  it("400s when consent.reviewed is missing", async () => {
    const listings = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    const jobId = (listings.json() as { listings: Array<{ id: string }> }).listings[0]!.id;
    const body = VALID_PREP_BODY(jobId);
    body.consent.reviewed = false;
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs/applications/prepare",
      payload: body,
    });
    assert.equal(res.statusCode, 400);
    const env = res.json() as { error: { code: string } };
    assert.equal(env.error.code, "validation_error");
  });
});

describe("POST /api/jobs/applications/:id/submit", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("requires acknowledgeStub:true on the body", async () => {
    const listings = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    const jobId = (listings.json() as { listings: Array<{ id: string }> }).listings[0]!.id;
    const prep = await app.inject({
      method: "POST",
      url: "/api/jobs/applications/prepare",
      payload: VALID_PREP_BODY(jobId),
    });
    const pkg = (prep.json() as { package: { id: string } }).package;
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/applications/${pkg.id}/submit`,
      payload: {},
    });
    assert.equal(res.statusCode, 400);
  });

  it("issues an approval handle (409) on first submit and records the deferral on grant", async () => {
    const listings = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    const jobId = (listings.json() as { listings: Array<{ id: string }> }).listings[0]!.id;
    const prep = await app.inject({
      method: "POST",
      url: "/api/jobs/applications/prepare",
      payload: VALID_PREP_BODY(jobId),
    });
    const pkg = (prep.json() as { package: { id: string; provider: string } }).package;

    const first = await app.inject({
      method: "POST",
      url: `/api/jobs/applications/${pkg.id}/submit`,
      payload: { acknowledgeStub: true },
    });
    assert.equal(first.statusCode, 409);
    const firstBody = first.json() as {
      error: { code: string; details: { approvalId: string } };
    };
    assert.equal(firstBody.error.code, "approval_required");
    const approvalId = firstBody.error.details.approvalId;
    assert.ok(approvalId, "approval id must be returned");

    // Grant the approval.
    const grant = await app.inject({
      method: "POST",
      url: `/api/approvals/${approvalId}/decision`,
      payload: { decision: "grant", reason: "test" },
    });
    assert.equal(grant.statusCode, 200);

    // Now submitting again with the approval id MUST NOT actually submit.
    const second = await app.inject({
      method: "POST",
      url: `/api/jobs/applications/${pkg.id}/submit`,
      payload: { acknowledgeStub: true, approvalId },
    });
    assert.equal(second.statusCode, 200);
    const secondBody = second.json() as {
      package: { state: string };
      submitted: boolean;
      auditId: string;
      reason: string;
    };
    assert.equal(secondBody.submitted, false, "real submission must NEVER occur in this slice");
    assert.equal(secondBody.package.state, "submission-deferred");
    assert.ok(secondBody.auditId);
    assert.match(secondBody.reason, /§12|stub|Stub|defer/);

    // Audit must contain the submit attempts (denied + partial).
    const audit = await app.inject({ method: "GET", url: "/api/audit" });
    const auditBody = audit.json() as {
      entries: Array<{
        actionClass: string;
        outcome: string;
        approvalId?: string;
        target: string;
      }>;
    };
    const submitEntries = auditBody.entries.filter(
      (e) => e.actionClass === "jobs.application.submit",
    );
    assert.ok(
      submitEntries.length >= 2,
      "must record at least an approval_required and a deferred attempt",
    );
    assert.ok(
      submitEntries.every((e) => /^jobs:[a-z]+:[^:]+$/.test(e.target)),
      "submit audit targets must be 'jobs:{provider}:{externalId}' with no duplicate provider segment",
    );
    assert.ok(
      submitEntries.some((e) => e.outcome === "partial"),
      "must record the deferred submission as 'partial'",
    );
  });

  it("records 'approval-denied' state when the approval is denied", async () => {
    const listings = await app.inject({ method: "GET", url: "/api/jobs/listings" });
    const jobId = (listings.json() as { listings: Array<{ id: string }> }).listings[1]!.id;
    const prep = await app.inject({
      method: "POST",
      url: "/api/jobs/applications/prepare",
      payload: VALID_PREP_BODY(jobId),
    });
    const pkg = (prep.json() as { package: { id: string } }).package;
    const first = await app.inject({
      method: "POST",
      url: `/api/jobs/applications/${pkg.id}/submit`,
      payload: { acknowledgeStub: true },
    });
    const approvalId = (first.json() as { error: { details: { approvalId: string } } }).error
      .details.approvalId;
    const deny = await app.inject({
      method: "POST",
      url: `/api/approvals/${approvalId}/decision`,
      payload: { decision: "deny", reason: "test deny" },
    });
    assert.equal(deny.statusCode, 200);
    const second = await app.inject({
      method: "POST",
      url: `/api/jobs/applications/${pkg.id}/submit`,
      payload: { acknowledgeStub: true, approvalId },
    });
    assert.equal(second.statusCode, 200);
    const body = second.json() as { submitted: boolean; package: { state: string } };
    assert.equal(body.submitted, false);
    assert.equal(body.package.state, "approval-denied");
  });
});
