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
  CreateStandingDismissRuleResponse,
  DismissedJobsResponse,
  JobDetail,
  JobDismissResponse,
  JobListing,
  JobProviderId,
  JobRestoreResponse,
  StandingDismissRulesResponse,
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
 *   5. Backend submit step uses the configured ADR-0017/0018 execution path.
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
    assert.equal(
      res.jobs.length,
      2,
      "distinct titles must produce two canonical rows",
    );
    db.close();
  });

  it("keeps multiple distinct valid roles at the same company visible", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const greenhouse = mkProvider("greenhouse", "Greenhouse", [
      mkListing({
        id: "greenhouse:1",
        provider: "greenhouse",
        externalId: "1",
        title: "Senior Backend Engineer",
        company: "Acme",
        location: "Remote",
      }),
      mkListing({
        id: "greenhouse:2",
        provider: "greenhouse",
        externalId: "2",
        title: "Senior Frontend Engineer",
        company: "Acme",
        location: "Remote",
      }),
      mkListing({
        id: "greenhouse:3",
        provider: "greenhouse",
        externalId: "3",
        title: "Senior Infrastructure Engineer",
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
    assert.equal(res.jobs.filter((j) => j.company === "Acme").length, 3);
    assert.equal(res.companyCapSuppressedCount, 0);
    db.close();
  });

  it("recent applications hide only the applied job, not the whole company", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const greenhouse = mkProvider("greenhouse", "Greenhouse", [
      mkListing({
        id: "greenhouse:1",
        provider: "greenhouse",
        externalId: "1",
        title: "Senior Backend Engineer",
        company: "Acme",
        location: "Remote",
      }),
      mkListing({
        id: "greenhouse:2",
        provider: "greenhouse",
        externalId: "2",
        title: "Senior Frontend Engineer",
        company: "Acme",
        location: "Remote",
      }),
      mkListing({
        id: "greenhouse:3",
        provider: "greenhouse",
        externalId: "3",
        title: "Senior Infrastructure Engineer",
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
    const before = await service.listAvailableJobs(5);
    assert.equal(before.jobs.filter((j) => j.company === "Acme").length, 3);
    await service.applyCanonical(before.jobs[0]!.id, {
      idempotencyKey: "recent-company-cap-1",
      resume: STUB_RESUME,
    });
    const after = await service.listAvailableJobs(5);
    assert.equal(after.jobs.filter((j) => j.company === "Acme").length, 2);
    assert.equal(after.companyCapSuppressedCount, 0);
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
    // Fixture-mode provider stub: never hits the wire. The real
    // wire-submit path (ADR-0017) is exercised in apps/backend/test/
    // job-wire-submit.test.ts with a mocked fetch.
    submitApplication: async () => ({
      ok: false,
      httpStatus: null,
      endpointShape: `${id}:test-stub`,
      reason: "Fixture-mode provider stub; no wire call.",
    }),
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
    assert.match(body.reason, /defer|unavailable|unverified|verified/i);

    // Progress trail is durable and terminates with the explicit
    // "submitted" step. The runner emits one row per provider field
    // plus the validation row at the end, so the list is richer than
    // the seeded five-step shape. The asserted invariants:
    //   - non-empty
    //   - opens with "preparing"
    //   - contains at least one of each milestone stage
    //   - the preview submit step is `skipped` when live apply is disabled
    //   - terminates with the validation row (stage: "submitted")
    const steps = body.record.progressSteps;
    assert.ok(steps.length > 0, "progress trail must be persisted");
    assert.equal(steps[0]!.stage, "preparing");
    const stages = new Set(steps.map((s) => s.stage));
    for (const required of [
      "preparing",
      "resolving_resume",
      "packaging",
      "submitting",
      "submitted",
    ] as const) {
      assert.ok(stages.has(required), `expected stage "${required}" in trail`);
    }
    const submitStep = steps.find((s) => s.stage === "submitting");
    assert.ok(submitStep);
    assert.equal(
      submitStep!.status,
      "skipped",
      "preview submit is skipped when live apply is disabled",
    );
    assert.equal(steps[steps.length - 1]!.stage, "submitted");
    // Every other step should be in a terminal status (passed/skipped/
    // requires_user_input/failed); no "pending"/"running" left dangling.
    for (const s of steps) {
      assert.notEqual(s.status, "pending", `step ${s.stage} still pending`);
      assert.notEqual(s.status, "running", `step ${s.stage} still running`);
      assert.notEqual(s.status, "active", `step ${s.stage} still active`);
    }
    // Validation result must be populated.
    assert.ok(body.record.validation, "validation result must be set");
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

// ---- Dismissals (ADR-0013) ------------------------------------------

describe("POST /api/jobs/canonical/:id/dismiss", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer();
  });
  after(async () => {
    await app.close();
  });

  it("removes the canonical row from /available and surfaces it in /dismissed", async () => {
    const before = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const beforeBody = before.json() as AvailableJobsResponse;
    const target = beforeBody.jobs[0]!;
    const dismissedBefore = beforeBody.dismissedCount;

    const dismissRes = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/dismiss`,
      payload: { reason: "Wrong stack." },
    });
    assert.equal(dismissRes.statusCode, 200);
    const dismissBody = dismissRes.json() as JobDismissResponse;
    assert.equal(dismissBody.dismissal.canonicalJobId, target.id);
    assert.equal(dismissBody.dismissal.reason, "Wrong stack.");
    assert.ok(dismissBody.auditId, "dismiss must emit an audit entry");

    const afterAvail = await app.inject({
      method: "GET",
      url: "/api/jobs/available",
    });
    const afterAvailBody = afterAvail.json() as AvailableJobsResponse;
    assert.ok(
      !afterAvailBody.jobs.some((j) => j.id === target.id),
      "dismissed job must not appear in /available",
    );
    assert.equal(afterAvailBody.dismissedCount, dismissedBefore + 1);

    const dismissed = await app.inject({
      method: "GET",
      url: "/api/jobs/dismissed",
    });
    const dismissedBody = dismissed.json() as DismissedJobsResponse;
    assert.ok(
      dismissedBody.dismissals.some((d) => d.canonicalJobId === target.id),
      "dismissed listing must include the just-dismissed job",
    );
  });

  it("re-dismissing the same canonical job is idempotent", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const target = (avail.json() as AvailableJobsResponse).jobs[0]!;

    const first = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/dismiss`,
      payload: {},
    });
    assert.equal(first.statusCode, 200);
    const second = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/dismiss`,
      payload: { reason: "Updated reason." },
    });
    assert.equal(second.statusCode, 200);

    const listed = await app.inject({
      method: "GET",
      url: "/api/jobs/dismissed",
    });
    const matches = (listed.json() as DismissedJobsResponse).dismissals.filter(
      (d) => d.canonicalJobId === target.id,
    );
    assert.equal(matches.length, 1, "must not duplicate the dismissal row");
    assert.equal(
      matches[0]!.reason,
      "Updated reason.",
      "re-dismiss must refresh the reason",
    );
  });

  it("404s on an unknown canonical id", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs/canonical/cj-nope/dismiss",
      payload: {},
    });
    assert.equal(res.statusCode, 404);
  });

  it("refuses to dismiss an already-applied job", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const target = (avail.json() as AvailableJobsResponse).jobs[0]!;
    const apply = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/apply`,
      payload: { idempotencyKey: "applied-then-dismiss", resume: STUB_RESUME },
    });
    assert.equal(apply.statusCode, 200);
    assert.equal(
      (apply.json() as ApplyCanonicalResponse).record.status,
      "applied",
    );

    const dismiss = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/dismiss`,
      payload: {},
    });
    assert.equal(dismiss.statusCode, 400);
  });
});

describe("POST /api/jobs/canonical/:id/restore", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer();
  });
  after(async () => {
    await app.close();
  });

  it("undoes a dismissal and lets the canonical row reappear in /available", async () => {
    const before = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const target = (before.json() as AvailableJobsResponse).jobs[0]!;
    await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/dismiss`,
      payload: {},
    });

    // Confirm it left the active list.
    const hidden = await app.inject({ method: "GET", url: "/api/jobs/available" });
    assert.ok(
      !(hidden.json() as AvailableJobsResponse).jobs.some(
        (j) => j.id === target.id,
      ),
    );

    const restoreRes = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/restore`,
    });
    assert.equal(restoreRes.statusCode, 200);
    const restoreBody = restoreRes.json() as JobRestoreResponse;
    assert.equal(restoreBody.canonicalJobId, target.id);
    assert.equal(
      restoreBody.reappearsInFeed,
      true,
      "canonical row still present + no application record → restore must let it return",
    );

    const after = await app.inject({ method: "GET", url: "/api/jobs/available" });
    assert.ok(
      (after.json() as AvailableJobsResponse).jobs.some(
        (j) => j.id === target.id,
      ),
      "restored job must reappear in /available",
    );
  });

  it("404s on a canonical that is not currently dismissed", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const target = (avail.json() as AvailableJobsResponse).jobs[0]!;
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/restore`,
    });
    assert.equal(res.statusCode, 404);
  });
});

describe("Dismissed-state durability across server restart", () => {
  it("a fresh server reading the same SQLite file still excludes the dismissed job", async () => {
    const dir = mkdtempSync(join(tmpdir(), "waz-jobs-dismiss-test-"));
    const dbPath = join(dir, "waz-dismiss.sqlite");
    const cfg = testConfig({
      database: { url: null, sqlitePath: dbPath },
    });

    let app = await freshServer(cfg);
    const beforeAvail = await app.inject({
      method: "GET",
      url: "/api/jobs/available",
    });
    const target = (beforeAvail.json() as AvailableJobsResponse).jobs[0]!;
    await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/dismiss`,
      payload: { reason: "across restart" },
    });
    await app.close();

    // Restart against the same file.
    app = await freshServer(cfg);
    const afterAvail = await app.inject({
      method: "GET",
      url: "/api/jobs/available",
    });
    assert.ok(
      !(afterAvail.json() as AvailableJobsResponse).jobs.some(
        (j) => j.id === target.id,
      ),
      "dismissed job must remain hidden after restart",
    );
    const afterDismissed = await app.inject({
      method: "GET",
      url: "/api/jobs/dismissed",
    });
    const dismissals = (afterDismissed.json() as DismissedJobsResponse)
      .dismissals;
    const match = dismissals.find((d) => d.canonicalJobId === target.id);
    assert.ok(match, "the durable dismissal must persist across restart");
    assert.equal(match!.reason, "across restart");
    await app.close();
  });
});

// ---- Standing dismiss rules (ADR-0014) ------------------------------

describe("POST /api/jobs/standing-rules (company)", () => {
  let app: FastifyInstance;
  let companyToBlock: string;

  before(async () => {
    app = await freshServer();
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    companyToBlock = (avail.json() as AvailableJobsResponse).jobs[0]!.company;
    assert.ok(companyToBlock.length > 0, "fixture company must be non-empty");
  });
  after(async () => {
    await app.close();
  });

  it("creates a rule and hides every matching canonical row from /available", async () => {
    const before = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const beforeJobs = (before.json() as AvailableJobsResponse).jobs;
    const matchingCount = beforeJobs.filter(
      (j) => j.company === companyToBlock,
    ).length;
    assert.ok(matchingCount >= 1);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/jobs/standing-rules",
      payload: { kind: "company", value: companyToBlock, reason: "Bad fit." },
    });
    assert.equal(createRes.statusCode, 200);
    const body = createRes.json() as CreateStandingDismissRuleResponse;
    assert.equal(body.created, true);
    assert.equal(body.rule.kind, "company");
    assert.equal(body.rule.displayValue, companyToBlock);
    assert.ok(body.matchedActiveJobs >= matchingCount);

    const after = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const afterBody = after.json() as AvailableJobsResponse;
    assert.ok(
      !afterBody.jobs.some((j) => j.company === companyToBlock),
      "no canonical row from a rule-blocked company may appear in /available",
    );
    assert.ok(afterBody.standingRuleSuppressedCount >= matchingCount);
  });

  it("re-creating an equivalent rule is idempotent (created=false)", async () => {
    const lower = companyToBlock.toUpperCase(); // different casing → same normalized
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs/standing-rules",
      payload: { kind: "company", value: lower },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as CreateStandingDismissRuleResponse;
    assert.equal(body.created, false, "casing variant must resolve to existing rule");

    const list = await app.inject({ method: "GET", url: "/api/jobs/standing-rules" });
    const rules = (list.json() as StandingDismissRulesResponse).rules.filter(
      (r) => r.kind === "company" && r.displayValue === companyToBlock,
    );
    assert.equal(rules.length, 1, "must not duplicate the standing rule row");
  });

  it("rejects unsupported kinds and empty values", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/jobs/standing-rules",
      payload: { kind: "title_pattern", value: "anything" },
    });
    assert.equal(bad.statusCode, 400);
    const empty = await app.inject({
      method: "POST",
      url: "/api/jobs/standing-rules",
      payload: { kind: "company", value: "   " },
    });
    assert.equal(empty.statusCode, 400);
  });

  it("DELETE removes the rule and matching rows reappear", async () => {
    const list = await app.inject({ method: "GET", url: "/api/jobs/standing-rules" });
    const rule = (list.json() as StandingDismissRulesResponse).rules.find(
      (r) => r.kind === "company" && r.displayValue === companyToBlock,
    );
    assert.ok(rule, "rule from earlier test must still be present");

    const del = await app.inject({
      method: "DELETE",
      url: `/api/jobs/standing-rules/${rule!.id}`,
    });
    assert.equal(del.statusCode, 200);
    const after = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const afterJobs = (after.json() as AvailableJobsResponse).jobs;
    assert.ok(
      afterJobs.some((j) => j.company === companyToBlock),
      "removing the rule must let matching rows reappear",
    );
  });
});

describe("Standing-rule dismissals survive server restart", () => {
  it("a fresh server reading the same SQLite file still hides matching rows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "waz-jobs-rule-test-"));
    const dbPath = join(dir, "waz-rule.sqlite");
    const cfg = testConfig({
      database: { url: null, sqlitePath: dbPath },
    });

    let app = await freshServer(cfg);
    const before = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const company = (before.json() as AvailableJobsResponse).jobs[0]!.company;

    await app.inject({
      method: "POST",
      url: "/api/jobs/standing-rules",
      payload: { kind: "company", value: company },
    });
    await app.close();

    app = await freshServer(cfg);
    const after = await app.inject({ method: "GET", url: "/api/jobs/available" });
    assert.ok(
      !(after.json() as AvailableJobsResponse).jobs.some(
        (j) => j.company === company,
      ),
      "standing rule must survive restart",
    );
    await app.close();
  });
});

describe("Apply against a rule-blocked canonical emits a rule-override warning", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("apply succeeds, warnings include the rule-override notice", async () => {
    const avail = await app.inject({ method: "GET", url: "/api/jobs/available" });
    const target = (avail.json() as AvailableJobsResponse).jobs[0]!;
    await app.inject({
      method: "POST",
      url: "/api/jobs/standing-rules",
      payload: { kind: "company", value: target.company },
    });
    const res = await app.inject({
      method: "POST",
      url: `/api/jobs/canonical/${target.id}/apply`,
      payload: { idempotencyKey: "rule-override-1", resume: STUB_RESUME },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ApplyCanonicalResponse;
    assert.equal(body.record.status, "applied");
    assert.ok(
      body.warnings.some((w) => /standing rule/i.test(w)),
      "rule-override warning must appear in the response warnings list",
    );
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
    postedAt: new Date().toISOString(),
    summary:
      "Senior AI and ML platform engineering role focused on LLM systems, ranking, recommendations, distributed systems, and technical leadership.",
    compensation: {
      display: "CAD 260,000 - 320,000",
      min: 260_000,
      max: 320_000,
      currency: "CAD",
      period: "year",
    },
    fixture: true,
  };
}

// satisfy unused-import linter for JobDetail (imported for symmetry)
const _USED: JobDetail | null = null;
void _USED;
