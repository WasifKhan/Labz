import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type {
  ApplicationRecordsResponse,
  ApplicationRecord,
  ApplyCanonicalResponse,
  AvailableJobsResponse,
  JobDetail,
  JobListing,
  JobProviderId,
} from "@waz/contracts";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { JobsService } from "../src/services/jobs.js";
import { deriveCanonicalHash } from "../src/services/jobs/canonical.js";
import type { JobProvider } from "../src/providers/jobs/index.js";

/**
 * Integration coverage for the canonical jobs feed + one-click apply.
 *
 * Maps directly to the validation requirements:
 *
 *   1. Cross-source dedup — same posting on two boards → 1 canonical row.
 *   2. Available list excludes already-applied jobs.
 *   3. Apply is idempotent at the DB layer; duplicate clicks → one row.
 *   4. Failed prerequisite (no resume) → durable needs_user_review.
 *   5. Backend submit step stays §12-deferred (root CLAUDE.md §12 floor).
 *   6. Applied state survives server restart (durable SQLite).
 *   7. Concurrent clicks resolve to a single record (UNIQUE constraint).
 *   8. Audit log captures discovery + apply attempts.
 */

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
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
    ...overrides,
  };
}

async function freshServer(cfg?: AppConfig): Promise<FastifyInstance> {
  const app = await buildServer({ config: cfg ?? testConfig() });
  await app.ready();
  return app;
}

// ---- Canonical-hash unit ---------------------------------------------

describe("deriveCanonicalHash", () => {
  it("collapses the same posting cross-board into one hash", () => {
    const greenhouse: JobListing = mkListing({
      id: "greenhouse:abc",
      provider: "greenhouse",
      externalId: "abc",
      title: "Senior Software Engineer — Platform",
      company: "Acme, Inc.",
      location: "Remote · United States",
    });
    const lever: JobListing = mkListing({
      id: "lever:xyz",
      provider: "lever",
      externalId: "xyz",
      title: "Senior Software Engineer, Platform",
      company: "Acme Inc",
      location: "Remote, US",
    });
    assert.equal(
      deriveCanonicalHash(greenhouse),
      deriveCanonicalHash(lever),
      "normalized identity must collapse company/title/location variants",
    );
  });

  it("promotes a listing's structured compensation onto the canonical row", async () => {
    // The first Greenhouse fixture carries a structured compensation
    // field; after discovery the canonical row must expose it as-is
    // rather than recomputing from the (compensation-less) summary.
    const app = await freshServer();
    const res = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const body = res.json() as AvailableJobsResponse;
    const withComp = body.jobs.find(
      (j) => j.compensation && j.compensation.min === 210_000,
    );
    assert.ok(
      withComp,
      "at least one fixture must surface its structured compensation",
    );
    assert.equal(withComp!.compensation!.currency, "USD");
    assert.equal(withComp!.compensation!.period, "year");
    await app.close();
  });

  it("keeps two different roles at the same company distinct", () => {
    const a = mkListing({
      id: "greenhouse:1",
      provider: "greenhouse",
      externalId: "1",
      title: "Backend Engineer",
      company: "Acme",
      location: "Remote",
    });
    const b = mkListing({
      id: "greenhouse:2",
      provider: "greenhouse",
      externalId: "2",
      title: "Frontend Engineer",
      company: "Acme",
      location: "Remote",
    });
    assert.notEqual(deriveCanonicalHash(a), deriveCanonicalHash(b));
  });
});

// ---- Cross-board dedup: two listings → one canonical row -----------

describe("Cross-board deduplication", () => {
  it("identical-role listings on greenhouse + lever collapse to ONE canonical job", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");

    const greenhouse = mkProvider("greenhouse", "Greenhouse", [
      mkListing({
        id: "greenhouse:gh-1",
        provider: "greenhouse",
        externalId: "gh-1",
        title: "Senior Software Engineer — Platform",
        company: "Acme, Inc.",
        location: "Remote · United States",
      }),
    ]);
    const lever = mkProvider("lever", "Lever", [
      mkListing({
        id: "lever:lv-1",
        provider: "lever",
        externalId: "lv-1",
        title: "Senior Software Engineer, Platform",
        company: "Acme Inc",
        location: "Remote, US",
      }),
    ]);
    const ashby = mkProvider("ashby", "Ashby", []);

    const service = new JobsService(
      testConfig(),
      audit,
      approvals,
      db,
      { providers: { greenhouse, lever, ashby } },
    );
    const res = await service.listAvailableJobs(5);
    assert.equal(
      res.jobs.length,
      1,
      "two cross-board listings with same identity must collapse to one canonical row",
    );
    const canonical = res.jobs[0]!;
    assert.equal(canonical.sources.length, 2);
    const providers = canonical.sources.map((s) => s.provider).sort();
    assert.deepEqual(providers, ["greenhouse", "lever"]);
    db.close();
  });

  it("distinct roles at the same company remain separate", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const greenhouse = mkProvider("greenhouse", "Greenhouse", [
      mkListing({
        id: "greenhouse:1",
        provider: "greenhouse",
        externalId: "1",
        title: "Backend Engineer",
        company: "Acme",
        location: "Remote",
      }),
      mkListing({
        id: "greenhouse:2",
        provider: "greenhouse",
        externalId: "2",
        title: "Frontend Engineer",
        company: "Acme",
        location: "Remote",
      }),
    ]);
    const lever = mkProvider("lever", "Lever", []);
    const ashby = mkProvider("ashby", "Ashby", []);
    const service = new JobsService(
      testConfig(),
      audit,
      approvals,
      db,
      { providers: { greenhouse, lever, ashby } },
    );
    const res = await service.listAvailableJobs(5);
    assert.equal(res.jobs.length, 2, "distinct titles must produce two canonical rows");
    db.close();
  });
});

function mkProvider(
  id: JobProviderId,
  displayName: string,
  listings: JobListing[],
): JobProvider {
  return {
    id,
    displayName,
    mode: "fixture",
    liveBoardSlug: null,
    describeState: async () => ({
      state: "fixture-only",
      notes: "test provider",
    }),
    listJobs: async () => ({
      listings,
      liveFetchUsed: false,
      fetchNote: "test",
    }),
    getJob: async (externalId: string) => {
      const l = listings.find((x) => x.externalId === externalId);
      if (!l) return null;
      return {
        detail: {
          ...l,
          descriptionMarkdown: "test",
          customQuestions: [],
          hasApplyUrl: true,
        },
        liveFetchUsed: false,
        fetchNote: "test",
      };
    },
  };
}

// ---- HTTP integration: GET /api/jobs/available ----------------------

describe("GET /api/jobs/available", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("returns canonical rows in fixture mode", async () => {
    const res = await app.inject({ method: "GET", url: "/api/jobs/available" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as AvailableJobsResponse;
    assert.ok(Array.isArray(body.jobs), "jobs must be an array");
    assert.ok(body.jobs.length > 0, "fixture mode must surface at least one job");
    for (const j of body.jobs) {
      assert.ok(j.id.startsWith("cj-"), "every job must carry a canonical id");
      assert.ok(j.sources.length >= 1, "every canonical must carry ≥1 source sighting");
      assert.ok(j.canonicalHash.length >= 8, "canonical hash must be populated");
    }
    assert.ok(body.providers.length === 3, "every provider must be listed");
  });
});

// ---- HTTP integration: idempotent apply -----------------------------

describe("POST /api/jobs/canonical/:id/apply — idempotency", () => {
  let app: FastifyInstance;
  let canonicalId: string;

  before(async () => {
    app = await freshServer();
    // Prime the canonical store.
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    canonicalId = (avail.json() as AvailableJobsResponse).jobs[0]!.id;
  });
  after(async () => { await app.close(); });

  it("first click drives straight to 'applied' (one-click per ADR-0010)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${canonicalId}/apply`,
      payload: {
        idempotencyKey: "test-key-1",
        resume: STUB_RESUME,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ApplyCanonicalResponse;
    assert.equal(body.created, true);
    assert.equal(body.record.status, "applied");
    assert.equal(
      body.record.approvalId,
      null,
      "ADR-0010: no approval is issued for the apply flow",
    );
    assert.match(body.reason, /§12|defer|staged/);
  });

  it("second click with the same key returns the same record without creating", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${canonicalId}/apply`,
      payload: {
        idempotencyKey: "test-key-1",
        resume: STUB_RESUME,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ApplyCanonicalResponse;
    assert.equal(body.created, false, "no new row may be created on repeat click");
  });

  it("second click with a NEW key still returns the existing canonical row", async () => {
    // The UNIQUE(canonical_job_id) constraint guarantees that a second
    // click on the same canonical job — even with a different
    // idempotency key — collapses to the existing record.
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${canonicalId}/apply`,
      payload: { idempotencyKey: "test-key-2", resume: STUB_RESUME },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ApplyCanonicalResponse;
    assert.equal(body.created, false, "must not double-apply same canonical job");
  });

  it("excludes the applied canonical job from /api/jobs/available", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const body = avail.json() as AvailableJobsResponse;
    assert.ok(
      !body.jobs.some((j) => j.id === canonicalId),
      "applied job must not appear in /available",
    );
    assert.ok(body.appliedCount >= 1);
  });

  it("does not surface jobs.application.* in the approval inbox (ADR-0010)", async () => {
    const pending = await app.inject({
      method: "GET",
      url: "/api/approvals/pending",
    });
    const inbox = pending.json() as {
      approvals: Array<{ actionClass: string }>;
    };
    assert.ok(
      !inbox.approvals.some((a) =>
        a.actionClass.startsWith("jobs.application."),
      ),
      "ADR-0010: apply flow must never produce an approval inbox card",
    );
  });

  it("§12 floor is still enforced — submitted=false + low-risk audit entries", async () => {
    const audit = await app.inject({ method: "GET", url: "/api/audit?limit=200" });
    const entries = (
      audit.json() as {
        entries: { actionClass: string; outcome: string; riskClass: string }[];
      }
    ).entries;
    const submitAttempts = entries.filter(
      (e) => e.actionClass === "jobs.application.submit",
    );
    assert.ok(submitAttempts.length >= 1, "must record at least one submit attempt");
    assert.ok(
      submitAttempts.every((e) => e.outcome !== "success"),
      "real third-party POST must never report 'success'",
    );
    assert.ok(
      submitAttempts.every((e) => e.riskClass === "low"),
      "ADR-0010: submit audit entries must be low-risk",
    );
  });
});

// ---- HTTP integration: durable across restart -----------------------

describe("Applied-state durability across server restart", () => {
  it("a fresh server reading the same SQLite file still excludes the job", async () => {
    const dir = mkdtempSync(join(tmpdir(), "waz-jobs-test-"));
    const dbPath = join(dir, "waz-restart.sqlite");
    const cfg = testConfig({
      database: { url: null, sqlitePath: dbPath },
    });

    let app = await freshServer(cfg);
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const canonicalId = (avail.json() as AvailableJobsResponse).jobs[0]!.id;
    const apply = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${canonicalId}/apply`,
      payload: { idempotencyKey: "durable-1", resume: STUB_RESUME },
    });
    const record = (apply.json() as ApplyCanonicalResponse).record;
    assert.equal(
      record.status,
      "applied",
      "one-click apply must reach 'applied' immediately (ADR-0010)",
    );
    await app.close();

    // Restart against the same file.
    app = await freshServer(cfg);
    const after = await app.inject({
      method: "GET",
      url: "/api/jobs/available",
    });
    const body = after.json() as AvailableJobsResponse;
    assert.ok(
      !body.jobs.some((j) => j.id === canonicalId),
      "applied job must remain hidden after restart",
    );
    const recs = await app.inject({
      method: "GET",
      url: "/api/jobs/application-records",
    });
    const records = (recs.json() as ApplicationRecordsResponse).records;
    assert.ok(
      records.some((r) => r.canonicalJobId === canonicalId && r.status === "applied"),
      "the durable row must persist across restart",
    );
    await app.close();
  });
});

// ---- HTTP integration: concurrent click race ------------------------

describe("Concurrent apply calls collapse to one record", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("ten parallel clicks → one durable record", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const canonicalId = (avail.json() as AvailableJobsResponse).jobs[0]!.id;

    const calls = Array.from({ length: 10 }).map((_, i) =>
      app.inject({
        method: "POST",
        url: `/api/jobs/canonical/${canonicalId}/apply`,
        payload: { idempotencyKey: `race-${i}` },
      }),
    );
    const results = await Promise.all(calls);
    for (const r of results) assert.equal(r.statusCode, 200);
    const createdCount = results.filter(
      (r) => (r.json() as ApplyCanonicalResponse).created,
    ).length;
    assert.equal(createdCount, 1, "exactly one create across all racers");

    const recs = await app.inject({
      method: "GET",
      url: "/api/jobs/application-records",
    });
    const records = (recs.json() as ApplicationRecordsResponse).records.filter(
      (r) => r.canonicalJobId === canonicalId,
    );
    assert.equal(records.length, 1, "one durable record per canonical job");
  });
});

// ---- HTTP integration: 404 on unknown canonical ---------------------

describe("Missing-resume path", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("apply with no resume and no Drive available → needs_user_review", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const canonicalId = (avail.json() as AvailableJobsResponse).jobs[0]!.id;
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${canonicalId}/apply`,
      payload: { idempotencyKey: "needs-review-1" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ApplyCanonicalResponse;
    assert.equal(body.record.status, "needs_user_review");
    assert.ok(
      /resume/i.test(body.record.statusReason ?? ""),
      "the reason must mention the missing resume",
    );
    // Excluded from /available because the row is non-terminal.
    const after = await app.inject({ method: "GET", url: "/api/jobs/available" });
    assert.ok(
      !(after.json() as AvailableJobsResponse).jobs.some((j) => j.id === canonicalId),
    );
  });
});

describe("POST /api/jobs/canonical/:id/apply — error paths", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("404s on a canonical id that does not exist", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs/canonical/cj-does-not-exist/apply",
      payload: {},
    });
    assert.equal(res.statusCode, 404);
  });
});

// ---- helpers --------------------------------------------------------

const STUB_RESUME = {
  id: "fixture-resume",
  source: "local-fixture" as const,
  name: "Resume-Wasif.pdf",
  mimeType: "application/pdf",
  webViewLink: null,
};

function mkListing(over: {
  id: string;
  provider: JobProviderId;
  externalId: string;
  title: string;
  company: string;
  location: string;
}): JobListing {
  return {
    id: over.id,
    provider: over.provider,
    externalId: over.externalId,
    title: over.title,
    company: over.company,
    location: over.location,
    team: null,
    employmentType: null,
    url: `https://example.invalid/${over.id}`,
    postedAt: null,
    summary: "test fixture listing",
    compensation: null,
    fixture: true,
  };
}

// satisfy unused-import linter for JobDetail (imported for symmetry)
const _USED: JobDetail | null = null;
void _USED;
