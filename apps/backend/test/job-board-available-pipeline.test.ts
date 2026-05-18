import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type {
  JobDetail,
  JobListing,
  JobProviderId,
} from "@waz/contracts";

import { openDatabase } from "../src/db/index.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { JobsService } from "../src/services/jobs.js";
import type {
  LlmCompletionInput,
  LlmCompletionOutput,
  LlmProvider,
} from "../src/providers/openai.js";
import type { JobProvider } from "../src/providers/jobs/index.js";

import { testConfig } from "./_helpers/config.js";

const STUB_RESUME = {
  id: "fixture-resume",
  source: "local-fixture" as const,
  name: "Resume-Wasif.pdf",
  mimeType: "application/pdf",
  webViewLink: null,
};

describe("available jobs pipeline", () => {
  it("searches every provider and returns at least 10 eligible jobs when one source has 10+", async () => {
    const calls: JobProviderId[] = [];
    const greenhouse = mkProvider("greenhouse", calls, makeJobs("greenhouse", 12));
    const lever = mkProvider("lever", calls, makeJobs("lever", 2));
    const ashby = mkProvider("ashby", calls, makeJobs("ashby", 2));
    const { service, db } = freshService({ greenhouse, lever, ashby });

    const res = await service.listAvailableJobs();

    assert.deepEqual(calls.sort(), ["ashby", "greenhouse", "lever"]);
    assert.ok(
      res.jobs.length >= 10,
      `expected at least 10 eligible jobs, got ${res.jobs.length}`,
    );
    assert.ok(
      res.jobs.some((j) => j.sources.some((s) => s.provider === "greenhouse")),
      "eligible jobs from the busy source must be retained",
    );
    db.close();
  });

  it("does not use recent company applications to suppress display eligibility", async () => {
    const calls: JobProviderId[] = [];
    const acme = [
      mkListing("greenhouse", "acme-1", "Principal AI Engineer", "Acme"),
      mkListing("greenhouse", "acme-2", "Staff AI Platform Engineer", "Acme"),
      mkListing("greenhouse", "acme-3", "Director of AI Engineering", "Acme"),
    ];
    const otherCompanies = Array.from({ length: 10 }, (_, i) =>
      mkListing(
        "lever",
        `other-${i}`,
        `Staff AI Engineer ${i}`,
        `Healthy ${i}`,
      ),
    );
    const greenhouse = mkProvider("greenhouse", calls, acme);
    const lever = mkProvider("lever", calls, otherCompanies);
    const ashby = mkProvider("ashby", calls, []);
    const { service, db } = freshService({ greenhouse, lever, ashby });

    const before = await service.listAvailableJobs();
    const acmeVisible = before.jobs.filter((j) => j.company === "Acme");
    assert.equal(acmeVisible.length, 3, "display should show all distinct valid Acme roles");

    await service.applyCanonical(acmeVisible[0]!.id, {
      idempotencyKey: "cap-acme-1",
      resume: STUB_RESUME,
    });
    await service.applyCanonical(acmeVisible[1]!.id, {
      idempotencyKey: "cap-acme-2",
      resume: STUB_RESUME,
    });

    const after = await service.listAvailableJobs();
    assert.equal(
      after.jobs.filter((j) => j.company === "Acme").length,
      1,
      "only the two applied canonical jobs should disappear; company-level display cap must not hide the third role",
    );
    assert.equal(after.companyCapSuppressedCount, 0);
    assert.ok(
      after.jobs.length >= 10,
      `other eligible companies must remain visible; got ${after.jobs.length}`,
    );
    assert.equal(new Set(after.jobs.map((j) => j.company)).size, after.jobs.length);
    db.close();
  });

  it("filters out non-engineering, below-threshold, and weak unknown-salary roles before the UI", async () => {
    const calls: JobProviderId[] = [];
    const eligible = Array.from({ length: 10 }, (_, i) =>
      mkListing(
        "greenhouse",
        `eligible-${i}`,
        `Staff ML Engineer ${i}`,
        `Eligible ${i}`,
        {
          summary:
            "Build production ML systems for ranking, personalization, " +
            "search, LLM evaluation, Python, AWS, Redis, Postgres, and FastAPI.",
          compensation: i % 2 === 0
            ? null
            : {
                display: "CAD 230k - CAD 270k",
                min: 230_000,
                max: 270_000,
                currency: "CAD",
                period: "year",
              },
        },
      ),
    );
    const excluded = [
      mkListing("lever", "sales", "AI Account Executive", "Salesy", {
        summary: "Sell AI products to enterprise customers.",
        compensation: {
          display: "CAD 300k OTE",
          min: 300_000,
          max: 300_000,
          currency: "CAD",
          period: "year",
        },
      }),
      mkListing("lever", "low", "Senior Backend Engineer", "LowPay", {
        summary: "Build distributed backend engineering systems in Python.",
        compensation: {
          display: "CAD 180k - CAD 210k",
          min: 180_000,
          max: 210_000,
          currency: "CAD",
          period: "year",
        },
      }),
      mkListing("ashby", "product", "AI Product Manager", "ProductOnly", {
        summary: "Competitive salary. Own roadmap and customer discovery.",
        compensation: null,
      }),
      mkListing("ashby", "consultant", "AI Solutions Consultant", "WeakAI", {
        summary: "Run demos and coordinate implementations with customers.",
        compensation: null,
      }),
    ];
    const greenhouse = mkProvider("greenhouse", calls, eligible);
    const lever = mkProvider("lever", calls, excluded.slice(0, 2));
    const ashby = mkProvider("ashby", calls, excluded.slice(2));
    const { service, audit, db } = freshService({ greenhouse, lever, ashby });

    const res = await service.listAvailableJobs();

    assert.ok(res.jobs.length >= 10, `expected healthy eligible pool, got ${res.jobs.length}`);
    const companies = new Set(res.jobs.map((j) => j.company));
    for (const company of ["Salesy", "LowPay", "ProductOnly", "WeakAI"]) {
      assert.equal(companies.has(company), false, `${company} should be filtered out`);
    }
    assert.ok(res.rankRejectedCount >= 4, "filtered roles should count as fit rejects");
    const eligibilityAudit = audit
      .list({ limit: 100 })
      .entries.find((e) => e.target === "jobs:eligibility");
    assert.ok(eligibilityAudit, "eligibility decisions should be auditable");
    const detail = eligibilityAudit.detail as {
      rejectedByReason?: Record<string, number>;
      rejectedSamples?: Array<{ reasonCode: string; salaryStatus: string }>;
    };
    assert.ok((detail.rejectedByReason?.non_engineering_role ?? 0) >= 2);
    assert.ok((detail.rejectedByReason?.known_salary_below_threshold ?? 0) >= 1);
    assert.ok(
      detail.rejectedSamples?.some(
        (s) =>
          s.reasonCode === "known_salary_below_threshold" &&
          s.salaryStatus === "known_below_threshold",
      ),
      "salary rejection reason should be inspectable",
    );
    db.close();
  });

  it("scans beyond the first noisy page before applying fit filters", async () => {
    const calls: JobProviderId[] = [];
    const noisy = Array.from({ length: 40 }, (_, i) =>
      mkListing("greenhouse", `noise-${i}`, `AI Marketing Manager ${i}`, `Noise ${i}`, {
        summary: "Own content marketing, campaign planning, and sales enablement.",
        compensation: {
          display: "CAD 260k - CAD 320k",
          min: 260_000,
          max: 320_000,
          currency: "CAD",
          period: "year",
        },
      }),
    );
    const eligible = Array.from({ length: 10 }, (_, i) =>
      mkListing(
        "greenhouse",
        `eligible-${i}`,
        `Staff AI Platform Engineer ${i}`,
        `Broad Eligible ${i}`,
      ),
    );
    const greenhouse = mkProvider("greenhouse", calls, [...noisy, ...eligible]);
    const { service, db } = freshService({ greenhouse });

    const res = await service.listAvailableJobs();

    assert.equal(calls[0], "greenhouse");
    assert.ok(res.discoveredCount >= 50);
    assert.ok(
      res.jobs.length >= 10,
      `expected eligible jobs past the noisy first page, got ${res.jobs.length}`,
    );
    assert.ok(
      res.jobs.filter((j) => j.company.startsWith("Broad Eligible")).length >= 10,
    );
    assert.ok(res.rankRejectedCount >= noisy.length);
    db.close();
  });

  it("refreshes canonical compensation when a provider improves an existing listing", async () => {
    const audit = new InMemoryAuditLog(500);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const firstCalls: JobProviderId[] = [];
    const initialListing = mkListing(
      "greenhouse",
      "refresh-comp",
      "Senior Backend Engineer",
      "RefreshComp",
      {
        summary: "Build backend infrastructure in Python.",
        compensation: null,
      },
    );
    const first = new JobsService(testConfig(), audit, approvals, db, {
      providers: { greenhouse: mkProvider("greenhouse", firstCalls, [initialListing]) },
    });
    await first.listAvailableJobs();

    const secondCalls: JobProviderId[] = [];
    const updatedListing = mkListing(
      "greenhouse",
      "refresh-comp",
      "Senior Backend Engineer",
      "RefreshComp",
      {
        summary: "Build backend infrastructure in Python.",
        compensation: {
          display: "CAD 260k - CAD 300k",
          min: 260_000,
          max: 300_000,
          currency: "CAD",
          period: "year",
        },
      },
    );
    const second = new JobsService(testConfig(), audit, approvals, db, {
      providers: { greenhouse: mkProvider("greenhouse", secondCalls, [updatedListing]) },
    });

    const res = await second.listAvailableJobs();
    const refreshed = res.jobs.find((j) => j.company === "RefreshComp");

    assert.ok(refreshed, "updated compensation should let the existing row pass");
    assert.equal(refreshed!.compensation?.max, 300_000);
    assert.equal(refreshed!.match.tier !== "reject", true);
    db.close();
  });

  it("hides durable rows from providers that are no longer configured", async () => {
    const audit = new InMemoryAuditLog(500);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const oldCalls: JobProviderId[] = [];
    const oldGreenhouse = mkProvider("greenhouse", oldCalls, [
      mkListing("greenhouse", "old-1", "Staff AI Engineer", "Old Slug Co"),
    ]);
    const initial = new JobsService(testConfig(), audit, approvals, db, {
      providers: {
        greenhouse: oldGreenhouse,
        lever: mkProvider("lever", oldCalls, []),
        ashby: mkProvider("ashby", oldCalls, []),
      },
    });
    await initial.listAvailableJobs();

    const liveCfg = testConfig({
      jobs: {
        ...testConfig().jobs,
        liveFetch: true,
        greenhouseBoard: null,
        leverCompany: null,
        ashbyOrg: null,
        greenhouseBoards: [],
        leverCompanies: [],
        ashbyOrgs: [],
      },
    });
    const remotiveCalls: JobProviderId[] = [];
    const remotive = mkProvider("remotive", remotiveCalls, [
      mkListing("remotive", "broad-1", "Staff AI Engineer", "Broad Source Co"),
    ]);
    const remoteokCalls: JobProviderId[] = [];
    const remoteok = mkProvider("remoteok", remoteokCalls, []);
    const himalayasCalls: JobProviderId[] = [];
    const himalayas = mkProvider("himalayas", himalayasCalls, []);
    const jobicyCalls: JobProviderId[] = [];
    const jobicy = mkProvider("jobicy", jobicyCalls, []);
    const arbeitnowCalls: JobProviderId[] = [];
    const arbeitnow = mkProvider("arbeitnow", arbeitnowCalls, []);
    const live = new JobsService(liveCfg, audit, approvals, db, {
      providers: { remotive, remoteok, himalayas, jobicy, arbeitnow },
    });

    const res = await live.listAvailableJobs();

    assert.deepEqual(remotiveCalls, ["remotive"]);
    // ADR-0038 + broad-discovery expansion: Remotive, RemoteOK,
    // Himalayas, Jobicy, and Arbeitnow are all registered as broad-
    // discovery sources in live mode. Order is insertion.
    assert.deepEqual(res.providers.map((p) => p.id), [
      "remotive",
      "remoteok",
      "himalayas",
      "jobicy",
      "arbeitnow",
    ]);
    assert.ok(res.jobs.some((j) => j.company === "Broad Source Co"));
    assert.equal(
      res.jobs.some((j) => j.company === "Old Slug Co"),
      false,
      "stale rows from no-longer-configured company slug providers must stay hidden",
    );
    db.close();
  });

  it("uses structured LLM relevance decisions to rerank eligible jobs", async () => {
    const calls: JobProviderId[] = [];
    const listings = [
      mkListing(
        "greenhouse",
        "software-rec",
        "Software Engineer, Product Systems",
        "RecFit",
        {
          summary:
            "Own recommendation systems, search ranking, personalization, " +
            "LLM evaluation, and production ML platform architecture.",
        },
      ),
      mkListing("greenhouse", "staff-ai", "Staff AI Engineer", "TitleFit", {
        summary: "Build internal AI tooling and backend services.",
      }),
      mkListing("greenhouse", "director-title", "Director of AI Strategy", "TitleTrap", {
        summary:
          "Own AI vendor partnerships, governance, executive roadmap workshops, " +
          "and stakeholder alignment with no hands-on engineering ownership.",
      }),
    ];
    const llm = new FakeLlmProvider((input) => {
      const payload = JSON.parse(input.userPrompt) as {
        jobs: Array<{ job_id: string; company: string }>;
      };
      const recFit = payload.jobs.find((j) => j.company === "RecFit")!;
      const titleFit = payload.jobs.find((j) => j.company === "TitleFit")!;
      const titleTrap = payload.jobs.find((j) => j.company === "TitleTrap")!;
      return JSON.stringify({
        decisions: [
          {
            job_id: recFit.job_id,
            include: true,
            relevance_score: 96,
            seniority_match: 84,
            geography_match: 100,
            compensation_match: 100,
            skill_match: 98,
            leadership_match: 65,
            reason_for_inclusion:
              "Generic title hides very strong recommendation systems and ML platform fit.",
            reason_for_exclusion: null,
          },
          {
            job_id: titleFit.job_id,
            include: true,
            relevance_score: 70,
            seniority_match: 80,
            geography_match: 100,
            compensation_match: 100,
            skill_match: 55,
            leadership_match: 30,
            reason_for_inclusion: "Relevant senior AI role, but weaker description-level fit.",
            reason_for_exclusion: null,
          },
          {
            job_id: titleTrap.job_id,
            include: false,
            relevance_score: 20,
            seniority_match: 75,
            geography_match: 100,
            compensation_match: 100,
            skill_match: 10,
            leadership_match: 30,
            reason_for_inclusion: null,
            reason_for_exclusion:
              "AI title is mostly business strategy and go-to-market, not technical AI/ML work.",
          },
        ],
      });
    });
    const { service, audit, db } = freshService(
      {
        greenhouse: mkProvider("greenhouse", calls, listings),
        lever: mkProvider("lever", calls, []),
        ashby: mkProvider("ashby", calls, []),
      },
      llm,
    );

    const res = await service.listAvailableJobs(5);

    assert.equal(res.jobs[0]!.company, "RecFit");
    assert.equal(res.jobs[0]!.match.score, 96);
    assert.equal(res.jobs.some((j) => j.company === "TitleTrap"), false);
    assert.equal(res.jobs[0]!.match.skillMatch, 98);
    assert.ok(res.jobs[0]!.match.tags.includes("LLM reviewed"));
    assert.match(res.jobs[0]!.match.reasonForInclusion ?? "", /recommendation systems/i);
    const llmAudit = audit
      .list({ limit: 50 })
      .entries.find((e) => e.actionClass === "jobs.relevance.llm.score");
    assert.ok(llmAudit, "LLM rerank must be audited");
    assert.equal(llmAudit.detail?.status, "success");
    db.close();
  });

  it("keeps heuristic ranking when LLM relevance output is malformed", async () => {
    const calls: JobProviderId[] = [];
    const llm = new FakeLlmProvider(() => "not json");
    const { service, audit, db } = freshService(
      {
        greenhouse: mkProvider("greenhouse", calls, [
          mkListing("greenhouse", "staff-ai", "Staff AI Engineer", "FallbackCo"),
        ]),
        lever: mkProvider("lever", calls, []),
        ashby: mkProvider("ashby", calls, []),
      },
      llm,
    );

    const res = await service.listAvailableJobs(5);

    assert.equal(res.jobs.length, 1);
    assert.equal(res.jobs[0]!.company, "FallbackCo");
    const llmAudit = audit
      .list({ limit: 50 })
      .entries.find((e) => e.actionClass === "jobs.relevance.llm.score");
    assert.ok(llmAudit, "failed LLM rerank must be audited");
    assert.equal(llmAudit.detail?.status, "failed");
    db.close();
  });
});

function freshService(
  providers: Partial<Record<JobProviderId, JobProvider>>,
  llmProvider: LlmProvider | null = null,
): {
  service: JobsService;
  audit: InMemoryAuditLog;
  db: ReturnType<typeof openDatabase>;
} {
  const audit = new InMemoryAuditLog(500);
  const approvals = new InMemoryApprovalsService(60, audit);
  const db = openDatabase(":memory:");
  return {
    service: new JobsService(testConfig(), audit, approvals, db, {
      providers,
      llmProvider,
    }),
    audit,
    db,
  };
}

class FakeLlmProvider implements LlmProvider {
  readonly id = "fake-llm";

  constructor(private readonly respond: (input: LlmCompletionInput) => string) {}

  isConfigured(): boolean {
    return true;
  }

  async complete(input: LlmCompletionInput): Promise<LlmCompletionOutput> {
    return {
      content: this.respond(input),
      model: "fake-relevance-model",
    };
  }
}

function mkProvider(
  id: JobProviderId,
  calls: JobProviderId[],
  listings: JobListing[],
): JobProvider {
  return {
    id,
    displayName: id,
    mode: "fixture",
    liveBoardSlug: null,
    describeState: async () => ({ state: "fixture-only", notes: "test" }),
    listJobs: async (limit: number) => {
      calls.push(id);
      return {
        listings: listings.slice(0, limit),
        liveFetchUsed: false,
        fetchNote: "test",
      };
    },
    getJob: async (externalId: string) => {
      const listing = listings.find((j) => j.externalId === externalId);
      if (!listing) return null;
      return {
        detail: detailFor(listing),
        liveFetchUsed: false,
        fetchNote: "test",
      };
    },
    submitApplication: async () => ({
      ok: false,
      httpStatus: null,
      endpointShape: `${id}:test`,
      reason: "Test provider never submits.",
    }),
  };
}

function makeJobs(provider: JobProviderId, count: number): JobListing[] {
  return Array.from({ length: count }, (_, i) =>
    mkListing(provider, `${provider}-${i}`, `Staff AI Engineer ${i}`, `${provider} ${i}`),
  );
}

function mkListing(
  provider: JobProviderId,
  externalId: string,
  title: string,
  company: string,
  overrides: Partial<JobListing> = {},
): JobListing {
  return {
    id: `${provider}:${externalId}`,
    provider,
    externalId,
    title,
    company,
    location: "Remote · Canada",
    team: "AI",
    employmentType: "Full-time",
    url: `https://example.invalid/${provider}/${externalId}`,
    applyUrl: `https://example.invalid/${provider}/${externalId}/apply`,
    postedAt: new Date().toISOString(),
    summary: "Build multi-agent LLM platform systems for production AI agents.",
    compensation: {
      display: "CAD 260k - CAD 320k",
      min: 260_000,
      max: 320_000,
      currency: "CAD",
      period: "year",
    },
    fixture: false,
    ...overrides,
  };
}

function detailFor(listing: JobListing): JobDetail {
  return {
    ...listing,
    descriptionMarkdown:
      "Build multi-agent LLM platform systems for production AI agents.",
    descriptionHtml: "",
    customQuestions: [],
    hasApplyUrl: true,
    responsibilities: [],
    requirements: [],
  };
}
