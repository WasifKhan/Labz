import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { CanonicalJob, JobCompensation } from "@waz/contracts";

import { classifyLocation } from "../src/services/jobs/location.js";
import { scoreCanonicalJob } from "../src/services/jobs/ranking.js";
import { classifyCompensation } from "../src/services/jobs/salary.js";

/**
 * Unit tests for the profile-aware job ranking stack:
 *
 *   - Salary normaliser (CAD conversion, ranges, period, fit tiers).
 *   - Location classifier (GTA hybrid acceptable; non-GTA rejected).
 *   - Ranking engine (seniority/agentic boosts, hard rejects, tags).
 *
 * Everything is pure and fixture-driven — no network, no DB.
 */

function makeJob(overrides: Partial<CanonicalJob> = {}): CanonicalJob {
  const base: CanonicalJob = {
    id: "cj-test",
    canonicalHash: "deadbeef",
    title: "Engineer",
    company: "Acme",
    location: "Toronto, ON",
    remote: false,
    team: null,
    employmentType: "Full-time",
    compensation: null,
    summary: "",
    sources: [],
    primaryProvider: "greenhouse",
    primaryUrl: "https://example.com",
    postedAt: new Date().toISOString(),
    discoveredAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

function comp(c: Partial<JobCompensation>): JobCompensation {
  return {
    display: c.display ?? "—",
    min: c.min ?? null,
    max: c.max ?? null,
    currency: c.currency ?? null,
    period: c.period ?? "year",
  };
}

describe("classifyCompensation — CAD normalisation", () => {
  it("flags CAD 300k as confirmed above target", () => {
    const r = classifyCompensation(
      makeJob({
        compensation: comp({ min: 280_000, max: 320_000, currency: "CAD" }),
      }),
    );
    assert.equal(r.fit, "confirmed_above_target");
    assert.equal(r.sourceCurrency, "CAD");
    assert.ok(r.cadUpperPerYear! >= 250_000);
  });

  it("converts USD 220k to likely_above_target (>= CAD 250k after FX)", () => {
    const r = classifyCompensation(
      makeJob({
        compensation: comp({ min: 200_000, max: 220_000, currency: "USD" }),
      }),
    );
    // 220k * 1.35 ≈ 297k CAD — comfortably above target.
    assert.ok(r.fit === "confirmed_above_target" || r.fit === "likely_above_target");
    assert.ok(r.cadUpperPerYear! >= 250_000);
  });

  it("flags USD 100k as below target", () => {
    const r = classifyCompensation(
      makeJob({ compensation: comp({ min: 90_000, max: 110_000, currency: "USD" }) }),
    );
    // 110k * 1.35 ≈ 148.5k CAD — below 85% of 250k.
    assert.equal(r.fit, "below_target");
  });

  it("flags USD 50k as clearly too low", () => {
    const r = classifyCompensation(
      makeJob({ compensation: comp({ min: 40_000, max: 60_000, currency: "USD" }) }),
    );
    assert.equal(r.fit, "clearly_too_low");
  });

  it("returns unknown_salary when comp is missing", () => {
    const r = classifyCompensation(makeJob({ compensation: null }));
    assert.equal(r.fit, "unknown_salary");
    assert.equal(r.cadUpperPerYear, null);
  });

  it("annualises hourly comp correctly", () => {
    const r = classifyCompensation(
      makeJob({
        compensation: comp({ min: 130, max: 160, currency: "CAD", period: "hour" }),
      }),
    );
    // 160 * 2080 = 332,800 CAD — confirmed above target.
    assert.equal(r.fit, "confirmed_above_target");
  });
});

describe("classifyLocation", () => {
  it("classifies 'Remote · Canada' as remote_preferred", () => {
    const v = classifyLocation(makeJob({ location: "Remote · Canada" }));
    assert.equal(v.fit, "remote_preferred");
    assert.equal(v.isRemote, true);
  });

  it("classifies 'Remote · Worldwide' as remote_acceptable", () => {
    const v = classifyLocation(makeJob({ location: "Remote · Worldwide" }));
    assert.equal(v.fit, "remote_acceptable");
  });

  it("accepts hybrid in Toronto", () => {
    const v = classifyLocation(makeJob({ location: "Hybrid · Toronto, ON" }));
    assert.equal(v.fit, "gta_hybrid_or_onsite");
    assert.equal(v.inGta, true);
  });

  it("rejects hybrid in New York", () => {
    const v = classifyLocation(makeJob({ location: "Hybrid · New York, NY" }));
    assert.equal(v.fit, "non_gta_onsite_reject");
  });

  it("rejects on-site in SF", () => {
    const v = classifyLocation(makeJob({ location: "San Francisco, CA" }));
    assert.equal(v.fit, "non_gta_onsite_reject");
  });

  it("treats no location as unclear, not reject", () => {
    const v = classifyLocation(makeJob({ location: "" }));
    assert.equal(v.fit, "location_unclear");
  });

  it("classifies Mississauga as GTA", () => {
    const v = classifyLocation(makeJob({ location: "Mississauga, ON" }));
    assert.equal(v.fit, "gta_hybrid_or_onsite");
    assert.equal(v.inGta, true);
  });
});

describe("scoreCanonicalJob — seniority + domain", () => {
  it("ranks an Agentic AI Manager remote-Canada role as bullseye", () => {
    const job = makeJob({
      title: "Agentic AI Manager",
      summary:
        "Lead a team building multi-agent LLM orchestration on top of MCP. " +
        "Mentor staff engineers and own the platform roadmap.",
      location: "Remote · Canada",
      compensation: comp({ min: 280_000, max: 330_000, currency: "CAD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.equal(r.tier, "bullseye");
    assert.ok(r.tags.includes("Agentic AI"));
    assert.ok(r.tags.includes("LLM Platform"));
    assert.ok(r.tags.includes("Bullseye title"));
    assert.ok(r.tags.includes("Confirmed comp"));
    assert.ok(r.score >= 75);
  });

  it("ranks a Staff ML Engineer remote-US role highly even without salary", () => {
    const job = makeJob({
      title: "Staff ML Engineer, LLM Platform",
      summary:
        "Build production RAG pipelines, run LLM evals, fine-tune Llama " +
        "for our customers. Strong leadership ownership expected.",
      location: "Remote · US",
      compensation: null,
    });
    const r = scoreCanonicalJob(job);
    assert.notEqual(r.tier, "reject");
    assert.notEqual(r.tier, "weak");
    // Salary is unknown but role is senior — concerns must mention it.
    const concernsJoined = r.concerns.join(" ");
    assert.match(concernsJoined, /not listed|unknown/i);
    assert.ok(r.tags.includes("Senior AI title"));
  });

  it("rejects an Intern title", () => {
    const job = makeJob({
      title: "ML Intern",
      summary: "Help our LLM team with evaluation scripts.",
      location: "Remote · Canada",
    });
    const r = scoreCanonicalJob(job);
    assert.equal(r.tier, "reject");
    assert.ok(r.concerns.join(" ").toLowerCase().includes("junior"));
  });

  it("rejects a Hybrid NYC role even with strong AI signals", () => {
    const job = makeJob({
      title: "Staff AI Engineer",
      summary:
        "Build agentic AI workflows with LLMs, MCP, RAG. Lead a team.",
      location: "Hybrid · New York, NY",
      compensation: comp({ min: 300_000, max: 380_000, currency: "USD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.equal(r.tier, "reject");
    assert.ok(r.concerns.join(" ").toLowerCase().includes("gta"));
  });

  it("rejects clearly-too-low compensation regardless of fit", () => {
    const job = makeJob({
      title: "Senior AI Engineer",
      summary: "Agentic AI, LLM platform, leadership.",
      location: "Remote · Canada",
      compensation: comp({ min: 60_000, max: 80_000, currency: "USD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.equal(r.tier, "reject");
  });

  it("does NOT reject solely on missing title match — uses description", () => {
    const job = makeJob({
      title: "Engineering Manager",
      summary:
        "Manage a team building agentic AI copilots with MCP and " +
        "multi-agent orchestration. Production LLM platform.",
      location: "Remote · Canada",
      compensation: comp({ min: 260_000, max: 310_000, currency: "CAD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.notEqual(r.tier, "reject");
    assert.ok(r.tags.includes("Agentic AI"));
    assert.ok(r.tags.includes("Leadership"));
  });

  it("downranks data-analyst roles even when title says AI", () => {
    const job = makeJob({
      title: "AI Data Analyst",
      summary: "SQL, Tableau, run KPI dashboards for the AI team.",
      location: "Remote · Canada",
      compensation: comp({ min: 90_000, max: 120_000, currency: "CAD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.ok(
      r.tier === "weak" || r.tier === "reject",
      `expected weak/reject tier, got ${r.tier}`,
    );
  });

  it("promotes the Wasif core profile combo (≈250K + AI + GTA) to strong", () => {
    // Mirrors the ashby fixture for Helix Memory Labs — bare "ML
    // Engineer" title that historically scored as weak despite hitting
    // every core signal (comp toward 250K, agentic AI description,
    // Toronto). The CLAUDE.md §1 invariant says this is always strong.
    const job = makeJob({
      title: "ML Engineer — Memory & Retrieval",
      summary:
        "Design the durable and episodic memory layers of an agentic OS, " +
        "with first-class source attribution and retention rules.",
      location: "Toronto, ON",
      compensation: comp({ min: 185_000, max: 225_000, currency: "CAD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.ok(
      r.tier === "strong" || r.tier === "bullseye",
      `expected strong/bullseye tier for core-profile combo, got ${r.tier} (score ${r.score})`,
    );
    assert.ok(r.score >= 60);
    assert.ok(r.tags.includes("Core profile combo"));
  });

  it("does NOT fire the core profile combo for a non-target role", () => {
    // High comp + Remote Canada, but it's a data analyst — combo must
    // refuse to promote.
    const job = makeJob({
      title: "AI Data Analyst",
      summary: "SQL, Tableau, KPI dashboards. Some LLM exposure.",
      location: "Remote · Canada",
      compensation: comp({ min: 260_000, max: 290_000, currency: "CAD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.ok(
      r.tier !== "strong" && r.tier !== "bullseye",
      `expected non-strong tier for non-target role, got ${r.tier}`,
    );
    assert.ok(!r.tags.includes("Core profile combo"));
  });

  it("does NOT fire the core profile combo when comp is below target", () => {
    const job = makeJob({
      title: "ML Engineer",
      summary: "Agentic AI, LLM platform work.",
      location: "Toronto, ON",
      compensation: comp({ min: 120_000, max: 150_000, currency: "CAD" }),
    });
    const r = scoreCanonicalJob(job);
    assert.ok(!r.tags.includes("Core profile combo"));
  });

  it("produces a non-empty summary for every job", () => {
    const r = scoreCanonicalJob(
      makeJob({
        title: "Foobar Engineer",
        location: "Remote · Worldwide",
        summary: "Something unrelated.",
      }),
    );
    assert.ok(r.summary.length > 0);
  });
});

describe("scoreCanonicalJob — opts", () => {
  it("downgrades a non-GTA reject to a weak tier when hardRejectNonGta=false", () => {
    const job = makeJob({
      title: "Staff AI Engineer",
      summary: "LLM platform, agentic AI, multi-agent.",
      location: "Hybrid · Berlin",
      compensation: comp({ min: 180_000, max: 220_000, currency: "EUR" }),
    });
    const r = scoreCanonicalJob(job, { hardRejectNonGta: false });
    assert.notEqual(r.tier, "reject");
  });
});
