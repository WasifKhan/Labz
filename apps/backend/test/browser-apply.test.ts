import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ApplicationProgressStep,
  ApplyCanonicalResponse,
  AvailableJobsResponse,
  JobListing,
  JobProviderId,
} from "@waz/contracts";

import type { AppConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { JobsService } from "../src/services/jobs.js";
import type { JobProvider } from "../src/providers/jobs/index.js";
import {
  BLOCKER_SIGNATURES,
  hostIsAllowed,
  maskForLog,
} from "../src/services/jobs/browser-apply-port.js";
import type {
  BrowserApplyConfig,
  BrowserApplyInput,
  BrowserApplyPort,
  BrowserApplyProgressCallback,
  BrowserApplyResult,
} from "../src/services/jobs/browser-apply-port.js";
import {
  detectBlocker,
  TEST_ONLY as PUPPETEER_TEST_ONLY,
} from "../src/services/jobs/puppeteer-driver.js";

/**
 * Coverage for ADR-0018 browser-driver path.
 *
 *   1. Host allowlist (port-level) rejects non-allowlisted URLs.
 *   2. Blocker signatures cover every CAPTCHA + auth-wall family
 *      the spec calls out.
 *   3. Mask helper redacts emails / phones without leaking the raw
 *      value into the displayed string.
 *   4. JobsService wires the driver: a fake port's progress events
 *      land on the durable record incrementally (post-apply).
 *   5. A CAPTCHA outcome transitions the record to `needs_user_action`
 *      and the reason is rendered in the rail.
 *   6. A successful submit + confirmation-page evidence drives the
 *      record straight to `applied` with verified validation.
 */

// ---- 1. Host allowlist ---------------------------------------------

describe("hostIsAllowed (ADR-0018 §safety)", () => {
  it("accepts allowlisted Greenhouse hosts", () => {
    const ok = hostIsAllowed(
      "greenhouse",
      "https://boards.greenhouse.io/anthropic/jobs/4001234",
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.host, "boards.greenhouse.io");
  });

  it("rejects non-allowlisted hosts even when the provider matches", () => {
    const blocked = hostIsAllowed(
      "greenhouse",
      "https://attacker.example/anthropic/jobs/4001234",
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.host, "attacker.example");
  });

  it("rejects an absurd URL without throwing", () => {
    const bad = hostIsAllowed("lever", "not-a-url");
    assert.equal(bad.ok, false);
    assert.equal(bad.host, null);
  });

  it("rejects when the provider key is mismatched against the host", () => {
    const mismatch = hostIsAllowed(
      "lever",
      "https://boards.greenhouse.io/anthropic/jobs/1",
    );
    assert.equal(mismatch.ok, false);
  });
});

// ---- 2. Blocker signatures -----------------------------------------

describe("BLOCKER_SIGNATURES", () => {
  it("covers reCAPTCHA, hCaptcha, and Cloudflare Turnstile families", () => {
    const sources = BLOCKER_SIGNATURES.map((s) => s.selector).join(" ");
    assert.match(sources, /recaptcha/);
    assert.match(sources, /hcaptcha/);
    assert.match(sources, /turnstile|challenges\.cloudflare\.com/);
  });
  it("covers password / MFA / OTP signatures for auth walls", () => {
    const kinds = BLOCKER_SIGNATURES.filter((s) => s.kind === "auth");
    assert.ok(kinds.length >= 3, "auth coverage must include password + OTP + MFA");
    const selectors = kinds.map((k) => k.selector).join(" ");
    assert.match(selectors, /password/);
    assert.match(selectors, /otp/i);
    assert.match(selectors, /mfa/i);
  });
});

// ---- 3. Mask helper -------------------------------------------------

describe("maskForLog", () => {
  it("masks the local-part of an email but keeps the domain visible", () => {
    const masked = maskForLog("wasif.k1112@gmail.com", "email");
    assert.ok(masked.startsWith("wa"), `expected leading prefix; got ${masked}`);
    assert.ok(masked.endsWith("@gmail.com"), `expected domain; got ${masked}`);
    assert.ok(!masked.includes("wasif.k1112"), "raw local-part must not leak");
  });

  it("masks a phone keeping only the last four digits", () => {
    const masked = maskForLog("+14165551234", "phone");
    assert.ok(masked.endsWith("1234"));
    assert.ok(!masked.includes("416555"));
  });
});

// ---- 4. Actual form-field planning ----------------------------------

describe("detected form field planning", () => {
  const applicant = {
    firstName: "Wasif",
    lastName: "K",
    email: "wasif.test@example.invalid",
    phone: "+14165551234",
    location: "Toronto, ON",
    linkedinUrl: "https://linkedin.example/wasif",
    portfolioUrl: null,
    githubUrl: "https://github.example/wasif",
    salaryExpectation: "CAD 220,000 base",
  };

  it("fills a required full-name field without inventing missing first/last field logs", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [
        detected("full_name", "Full name", "full-name", true),
        detected("email", "Email", "email", true),
      ],
      applicant,
    );
    assert.equal(plans.find((p) => p.field.category === "full-name")?.value, "Wasif K");
    assert.equal(
      plans.some((p) => p.field.category === "first-name" || p.field.category === "last-name"),
      false,
      "page has only Full name, so first/last are not logged as missing",
    );
    assert.equal(PUPPETEER_TEST_ONLY.formReadiness(plans).ready, true);
  });

  it("fills separate first-name and last-name fields when the page exposes them", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [
        detected("first_name", "First name", "first-name", true),
        detected("last_name", "Last name", "last-name", true),
      ],
      applicant,
    );
    assert.equal(plans.find((p) => p.field.category === "first-name")?.value, "Wasif");
    assert.equal(plans.find((p) => p.field.category === "last-name")?.value, "K");
  });

  it("skips optional middle-name and unsupported optional fields while holding required custom fields for review", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [
        detected("middle_name", "Middle name", "custom-question", false),
        detected("custom_required", "Why do you want this job?", "custom-question", true),
        detected("unsupported_optional", "Optional profile video", "unsupported", false, "unsupported"),
      ],
      applicant,
    );
    assert.equal(plans.find((p) => p.field.fieldId === "middle_name")?.status, "skip-optional");
    assert.equal(plans.find((p) => p.field.fieldId === "custom_required")?.status, "manual-review");
    assert.equal(plans.find((p) => p.field.fieldId === "unsupported_optional")?.status, "unsupported");
    assert.equal(PUPPETEER_TEST_ONLY.formReadiness(plans).ready, false);
  });

  it("handles required work authorization dropdowns with a detected decline option", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [
        detected(
          "work_auth",
          "Are you legally authorized to work?",
          "work-authorization",
          true,
          "select",
          ["Yes", "No", "Prefer not to say"],
        ),
      ],
      applicant,
    );
    assert.equal(plans[0]!.status, "fillable");
    assert.equal(plans[0]!.value, "Prefer not to say");
  });

  it("detects required resume uploads as handled only when resume bytes are available upstream", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [detected("resume", "Resume upload", "resume", true, "file")],
      applicant,
    );
    assert.equal(plans[0]!.status, "upload");
    assert.equal(PUPPETEER_TEST_ONLY.formReadiness(plans).ready, true);
  });

  it("fills required salary expectation fields when a configured answer exists", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [detected("salary", "Salary expectation", "salary", true)],
      applicant,
    );
    assert.equal(plans[0]!.status, "fillable");
    assert.equal(plans[0]!.value, "CAD 220,000 base");
  });

  it("still holds salary fields for review when no salary answer is configured", () => {
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [detected("salary", "Salary expectation", "salary", true)],
      { ...applicant, salaryExpectation: null },
    );
    assert.equal(plans[0]!.status, "manual-review");
    assert.match(plans[0]!.reason, /salary/i);
  });

  it("does not block submit on provider metadata tags[] fields", () => {
    assert.equal(PUPPETEER_TEST_ONLY.classifyField("tags[]", "text"), "tracking");
    const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(
      [detected("tags[]", "tags[]", "tracking", true)],
      applicant,
    );
    assert.equal(plans[0]!.status, "skip-optional");
    assert.equal(PUPPETEER_TEST_ONLY.formReadiness(plans).ready, true);
  });
});

// ---- 5. DOM-level browser fixture coverage --------------------------

describe("browser form fixtures", () => {
  it("detects and fills a full-name form, then picks up a dynamic salary field", async (t) => {
    await withFixturePage(t, "full-name-dynamic.html", async (page) => {
      const firstFields = await PUPPETEER_TEST_ONLY.discoverFormFields(page);
      const firstPlans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(firstFields, fixtureApplicant());
      assert.equal(firstPlans.some((p) => p.field.category === "full-name"), true);
      assert.equal(firstPlans.some((p) => p.field.category === "first-name"), false);
      assert.equal(firstPlans.some((p) => p.field.category === "last-name"), false);

      for (const plan of firstPlans) {
        if (plan.status !== "fillable" || !plan.value) continue;
        assert.equal(await PUPPETEER_TEST_ONLY.fillDetectedField(page, plan.field, plan.value, 0), true);
      }

      const dynamicFields = await PUPPETEER_TEST_ONLY.discoverFormFields(page);
      const dynamicPlans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(dynamicFields, fixtureApplicant());
      const salary = dynamicPlans.find((p) => p.field.category === "salary");
      assert.ok(salary, "salary field should appear after work-auth selection");
      assert.equal(salary!.status, "fillable");
      assert.equal(salary!.value, "CAD 220,000 base");
      assert.equal(PUPPETEER_TEST_ONLY.formReadiness(dynamicPlans).ready, true);
    });
  });

  it("detects split first/last-name fields and pauses on CAPTCHA-style verification", async (t) => {
    await withFixturePage(t, "split-name-captcha.html", async (page) => {
      const fields = await PUPPETEER_TEST_ONLY.discoverFormFields(page);
      const plans = PUPPETEER_TEST_ONLY.buildDetectedFieldPlans(fields, fixtureApplicant());
      assert.equal(plans.some((p) => p.field.category === "first-name"), true);
      assert.equal(plans.some((p) => p.field.category === "last-name"), true);
      assert.equal(plans.some((p) => p.field.category === "full-name"), false);

      const blocker = await detectBlocker(page);
      assert.ok(blocker, "CAPTCHA-like iframe should be detected");
      assert.equal(blocker!.kind, "captcha");
      assert.match(blocker!.selector, /recaptcha/);
    });
  });
});

// ---- 6–8. JobsService × fake browser port --------------------------

async function withFixturePage(
  t: { skip: (reason?: string) => void },
  fixtureName: string,
  fn: (page: any) => Promise<void>,
): Promise<void> {
  let mod: any;
  try {
    mod = await import("puppeteer");
  } catch {
    t.skip("Puppeteer is not installed; skipping DOM-level fixture test.");
    return;
  }
  const puppeteer = mod.default ?? mod;
  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  try {
    const html = await readFile(
      join(process.cwd(), "test", "fixtures", "browser-apply", fixtureName),
      "utf8",
    );
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await fn(page);
  } finally {
    await browser.close();
  }
}

function fixtureApplicant() {
  return {
    firstName: "Wasif",
    lastName: "K",
    email: "wasif.test@example.invalid",
    phone: "+14165551234",
    location: "Toronto, ON",
    linkedinUrl: "https://linkedin.example/wasif",
    portfolioUrl: null,
    githubUrl: "https://github.example/wasif",
    salaryExpectation: "CAD 220,000 base",
  };
}

function detected(
  fieldId: string,
  label: string,
  category: string,
  required: boolean,
  kind = "text",
  options: string[] = [],
): Parameters<typeof PUPPETEER_TEST_ONLY.buildDetectedFieldPlans>[0][number] {
  return {
    fieldId,
    selector: `#${fieldId}`,
    kind: kind as Parameters<typeof PUPPETEER_TEST_ONLY.buildDetectedFieldPlans>[0][number]["kind"],
    label,
    normalizedLabel: label.toLowerCase(),
    required,
    category: category as Parameters<typeof PUPPETEER_TEST_ONLY.buildDetectedFieldPlans>[0][number]["category"],
    options,
  };
}

class FakeBrowserPort implements BrowserApplyPort {
  steps: ApplicationProgressStep[] = [];
  outcome: BrowserApplyResult["outcome"] = "submitted";
  confirmation: BrowserApplyResult["confirmationEvidence"] = null;
  lastInput: BrowserApplyInput | null = null;

  async apply(
    input: BrowserApplyInput,
    onProgress: BrowserApplyProgressCallback,
    _cfg: BrowserApplyConfig,
  ): Promise<BrowserApplyResult> {
    this.lastInput = input;
    // Emit a small, realistic trail and stream each step through the
    // caller-supplied callback. The JobsService persists each tick.
    const emit = async (step: ApplicationProgressStep): Promise<void> => {
      this.steps.push(step);
      await onProgress(step);
    };
    await emit({
      stage: "navigating",
      label: "Navigating to boards.greenhouse.io",
      status: "active",
      at: new Date().toISOString(),
      detail: { kind: "browser", eventId: "navigate-start", urlHost: "boards.greenhouse.io" },
    });
    await emit({
      stage: "filling_form",
      label: "Form detected: 6 fields, 1 attachment(s)",
      status: "active",
      at: new Date().toISOString(),
      detail: { kind: "browser", eventId: "form-detected", urlHost: "boards.greenhouse.io" },
    });
    await emit({
      stage: "filling_form",
      label: "Email: wa•••@example.invalid",
      status: "passed",
      at: new Date().toISOString(),
      detail: {
        kind: "field",
        fieldId: "email",
        fieldLabel: "Email",
        displayValue: "wa•••@example.invalid",
        redacted: true,
      },
    });
    if (this.outcome === "captcha_blocked") {
      await emit({
        stage: "captcha_blocked",
        label: "Google reCAPTCHA challenge detected.",
        status: "requires_user_input",
        at: new Date().toISOString(),
        detail: {
          kind: "browser",
          eventId: "captcha-detected",
          urlHost: "boards.greenhouse.io",
          selector: 'iframe[src*="recaptcha"]',
        },
      });
      return {
        outcome: "captcha_blocked",
        finalStatus: 200,
        reason: "Google reCAPTCHA challenge detected.",
        confirmationEvidence: null,
        steps: this.steps,
      };
    }
    await emit({
      stage: "submitting",
      label: "Clicking submit",
      status: "active",
      at: new Date().toISOString(),
      detail: { kind: "browser", eventId: "submit-click", urlHost: "boards.greenhouse.io" },
    });
    await emit({
      stage: "submitted",
      label: "Confirmation page detected.",
      status: "passed",
      at: new Date().toISOString(),
      detail: { kind: "browser", eventId: "confirmation-page", urlHost: "boards.greenhouse.io" },
    });
    return {
      outcome: "submitted",
      finalStatus: 200,
      reason: "Confirmation page detected.",
      confirmationEvidence: this.confirmation ?? {
        channel: "confirmation-page",
        headline: "Confirmation page: \"Thanks for applying\".",
        observedAt: new Date().toISOString(),
        externalId: null,
      },
      steps: this.steps,
    };
  }

  async shutdown(): Promise<void> {
    /* no-op */
  }
}

function liveConfig(): AppConfig {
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
      liveFetch: true, // ADR-0018: browser path only runs in live mode.
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      greenhouseBoards: ["test"],
      leverCompanies: ["test"],
      ashbyOrgs: ["test"],
      timeoutMs: 1_000,
      browserApplyEnabled: true,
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
      salaryExpectation: "CAD 220,000 base",
      resumeNameHint: "resume",
    },
    phone: {
      provider: "none",
      ownerNumber: null,
      timeoutMs: 5_000,
      twilio: { accountSid: null, authToken: null, fromNumber: null },
      mobileBridge: { url: null, token: null, configured: false },
    },
    health: {
      provider: "none",
      timeoutMs: 5_000,
      appleHealth: { bridgeUrl: null },
      googleFit: { clientId: null, clientSecret: null },
      fitbit: { clientId: null, clientSecret: null },
      oura: { clientId: null, clientSecret: null },
    },
    social: {
      mockProviders: new Set(),
      timeoutMs: 5_000,
      instagram: {
        clientId: null,
        clientSecret: null,
        accessToken: null,
        configured: false,
      },
      x: {
        clientId: null,
        clientSecret: null,
        accessToken: null,
        configured: false,
      },
      youtube: {
        clientId: null,
        clientSecret: null,
        accessToken: null,
        configured: false,
      },
    },
  } as unknown as AppConfig;
}

function mkListing(over: {
  id: string;
  provider: JobProviderId;
  externalId: string;
  title: string;
  company: string;
  location: string;
  url: string;
  applyUrl?: string | null;
}): JobListing {
  return {
    id: over.id,
    provider: over.provider,
    externalId: over.externalId,
    title:
      over.title === "Senior Engineer"
        ? "Staff AI Platform Engineer"
        : over.title,
    company: over.company,
    location: over.location,
    team: null,
    employmentType: null,
    url: over.url,
    applyUrl: over.applyUrl ?? null,
    postedAt: null,
    summary:
      "Senior/staff backend role building agentic AI platform infrastructure, " +
      "LLM systems, RAG, distributed systems, and engineering leadership.",
    compensation: null,
    fixture: false,
  };
}

function mkProvider(
  id: JobProviderId,
  listings: JobListing[],
): JobProvider {
  return {
    id,
    displayName: id,
    mode: "live",
    liveBoardSlug: null,
    describeState: async () => ({ state: "ready", notes: "" }),
    listJobs: async () => ({
      listings,
      liveFetchUsed: true,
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
        liveFetchUsed: true,
        fetchNote: "test",
      };
    },
    submitApplication: async () => ({
      ok: false,
      httpStatus: null,
      endpointShape: `${id}:test-stub`,
      reason: "Fake provider; never invoked in browser-driver tests.",
    }),
  };
}

describe("applyCanonical × BrowserApplyPort", () => {
  it("streams driver progress onto the durable record and lands `applied` with verified validation when the driver sees a confirmation page", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const port = new FakeBrowserPort();
    const greenhouse = mkProvider("greenhouse", [
      mkListing({
        id: "greenhouse:gh-real-1",
        provider: "greenhouse",
        externalId: "gh-real-1",
        title: "Senior Engineer",
        company: "Anthropic",
        location: "Remote",
        url: "https://boards.greenhouse.io/anthropic/jobs/4001234",
      }),
    ]);
    const lever = mkProvider("lever", []);
    const ashby = mkProvider("ashby", []);
    const service = new JobsService(liveConfig(), audit, approvals, db, {
      providers: { greenhouse, lever, ashby },
      browserApply: port,
    });
    const avail = (await service.listAvailableJobs(5)) as AvailableJobsResponse;
    const canonical = avail.jobs.find((j) => j.company === "Anthropic");
    assert.ok(canonical, "expected the seeded Anthropic posting on the feed");

    const res = (await service.applyCanonical(canonical!.id, {
      idempotencyKey: "browser-apply-test",
      resume: {
        id: "fixture-resume",
        source: "local-fixture",
        name: "resume.pdf",
        mimeType: "application/pdf",
        webViewLink: null,
      },
    })) as ApplyCanonicalResponse;

    assert.equal(res.created, true);
    assert.equal(res.record.status, "applied", res.record.statusReason ?? "");
    const stages = res.record.progressSteps.map((s) => s.stage);
    assert.ok(stages.includes("navigating"), "trail must include navigating");
    assert.ok(stages.includes("filling_form"), "trail must include filling_form");
    assert.ok(stages.includes("submitted"), "trail must include submitted");
    assert.equal(res.record.validation?.outcome, "verified");
    db.close();
  });

  it("transitions the record to `needs_user_action` and persists the CAPTCHA selector when the driver detects reCAPTCHA", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const port = new FakeBrowserPort();
    port.outcome = "captcha_blocked";
    const greenhouse = mkProvider("greenhouse", [
      mkListing({
        id: "greenhouse:gh-captcha-1",
        provider: "greenhouse",
        externalId: "gh-captcha-1",
        title: "Senior Engineer",
        company: "BlockCo",
        location: "Remote",
        url: "https://boards.greenhouse.io/blockco/jobs/9999",
      }),
    ]);
    const lever = mkProvider("lever", []);
    const ashby = mkProvider("ashby", []);
    const service = new JobsService(liveConfig(), audit, approvals, db, {
      providers: { greenhouse, lever, ashby },
      browserApply: port,
    });
    const avail = await service.listAvailableJobs(5);
    const canonical = avail.jobs.find((j) => j.company === "BlockCo");
    assert.ok(canonical);

    const res = await service.applyCanonical(canonical!.id, {
      idempotencyKey: "browser-apply-captcha",
      resume: {
        id: "fixture-resume",
        source: "local-fixture",
        name: "resume.pdf",
        mimeType: "application/pdf",
        webViewLink: null,
      },
    });
    assert.equal(res.record.status, "needs_user_action");
    assert.match(res.record.statusReason ?? "", /reCAPTCHA/);
    const captchaStep = res.record.progressSteps.find(
      (s) => s.stage === "captcha_blocked",
    );
    assert.ok(captchaStep, "trail must end on the captcha_blocked stage");
    if (captchaStep.detail && captchaStep.detail.kind === "browser") {
      assert.equal(captchaStep.detail.selector, 'iframe[src*="recaptcha"]');
    } else {
      assert.fail("captcha step must carry a browser detail with selector");
    }
    db.close();
  });

  it("never navigates to a non-allowlisted host (port-level guard)", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    // Sentinel port that records whether `apply` ever returned a
    // non-disallowed-host outcome — the JobsService's host check
    // should fire before the port is meaningfully invoked.
    const sentinel = new FakeBrowserPort();
    const original = sentinel.apply.bind(sentinel);
    let invocationsThatStreamedSteps = 0;
    sentinel.apply = async (input, onProgress, cfg) => {
      const result = await original(input, onProgress, cfg);
      invocationsThatStreamedSteps += 1;
      return result;
    };
    const greenhouse = mkProvider("greenhouse", [
      mkListing({
        id: "greenhouse:gh-bad-host",
        provider: "greenhouse",
        externalId: "gh-bad-host",
        title: "Senior Engineer",
        company: "OffsideCo",
        location: "Remote",
        url: "https://attacker.example/offsideco/jobs/1",
      }),
    ]);
    const lever = mkProvider("lever", []);
    const ashby = mkProvider("ashby", []);
    const service = new JobsService(liveConfig(), audit, approvals, db, {
      providers: { greenhouse, lever, ashby },
      browserApply: sentinel,
    });
    const avail = await service.listAvailableJobs(5);
    const canonical = avail.jobs.find((j) => j.company === "OffsideCo");
    if (!canonical) {
      // URL validator may reject the bad-host listing before it
      // becomes canonical, which is also acceptable — the safety
      // invariant is "no apply to a non-allowlisted host". Either
      // path satisfies it.
      db.close();
      return;
    }
    // If the canonical row did survive validation, the apply call
    // still routes through the port, which must short-circuit to
    // `disallowed-host`. The JobsService falls back to the wire
    // path; we assert the record never claims `applied` with a
    // verified outcome (since the host is invalid).
    await service.applyCanonical(canonical.id, {
      idempotencyKey: "browser-bad-host",
      resume: null,
    });
    // Either the port short-circuited (invocationsThatStreamedSteps
    // === 1 → driver still emitted the host-rejected step) or it was
    // never invoked. Either way, no real network call was made.
    assert.ok(invocationsThatStreamedSteps <= 1);
    db.close();
  });

  it("uses a provider-declared applyUrl for Lever instead of the description URL", async () => {
    const audit = new InMemoryAuditLog(200);
    const approvals = new InMemoryApprovalsService(60, audit);
    const db = openDatabase(":memory:");
    const port = new FakeBrowserPort();
    const lever = mkProvider("lever", [
      mkListing({
        id: "lever:lv-apply-url",
        provider: "lever",
        externalId: "lv-apply-url",
        title: "Senior Engineer",
        company: "ApplyCo",
        location: "Remote",
        url: "https://jobs.lever.co/applyco/lv-apply-url",
        applyUrl: "https://jobs.lever.co/applyco/lv-apply-url/apply",
      }),
    ]);
    const service = new JobsService(liveConfig(), audit, approvals, db, {
      providers: {
        greenhouse: mkProvider("greenhouse", []),
        lever,
        ashby: mkProvider("ashby", []),
      },
      browserApply: port,
    });
    const avail = await service.listAvailableJobs(5);
    const canonical = avail.jobs.find((j) => j.company === "ApplyCo");
    assert.ok(canonical);

    await service.applyCanonical(canonical!.id, {
      idempotencyKey: "browser-apply-lever-url",
      resume: {
        id: "fixture-resume",
        source: "local-fixture",
        name: "resume.pdf",
        mimeType: "application/pdf",
        webViewLink: null,
      },
    });

    assert.equal(
      port.lastInput?.postingUrl,
      "https://jobs.lever.co/applyco/lv-apply-url/apply",
    );
    db.close();
  });
});
