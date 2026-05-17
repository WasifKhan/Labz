import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type {
  ApplicationValidationChannel,
  ApplicationValidationEvidence,
  CanonicalJob,
  JobDetail,
  JobProviderId,
  JobSourceRef,
} from "@waz/contracts";

import {
  runApplication,
  TEST_ONLY,
  type RunnerInputs,
} from "../src/services/jobs/application-runner.js";

/**
 * Unit coverage for the application runner. Validates the
 * provider-handler plans, redaction of sensitive values, and the
 * runner's honest preview-only behaviour: the "Click submit" step is
 * emitted as `skipped` on this non-live path, and the final validation
 * step reflects the probe's verdict verbatim.
 */

function makeCanonical(provider: JobProviderId): CanonicalJob {
  const source: JobSourceRef = {
    provider,
    externalId: `${provider}-test`,
    jobId: `${provider}:test`,
    url: `https://boards.example.com/${provider}/test`,
    fixture: false,
    applyUrl: null,
    firstSeenAt: "2026-05-14T00:00:00Z",
    lastSeenAt: "2026-05-14T00:00:00Z",
    urlValid: null,
  };
  return {
    id: `cj-${provider}`,
    canonicalHash: "h",
    title: "Senior Engineer",
    company: "Test Co",
    location: "Remote",
    remote: true,
    team: null,
    employmentType: null,
    compensation: null,
    summary: "—",
    sources: [source],
    primaryProvider: provider,
    primaryUrl: source.url,
    postedAt: null,
    discoveredAt: "2026-05-14T00:00:00Z",
    updatedAt: "2026-05-14T00:00:00Z",
  };
}

function makeInputs(provider: JobProviderId): RunnerInputs {
  const canonical = makeCanonical(provider);
  const detail: JobDetail = {
    ...canonical.sources[0]!,
    ...canonical,
    descriptionMarkdown: "",
    descriptionHtml: "",
    customQuestions: [],
    hasApplyUrl: true,
    responsibilities: [],
    requirements: [],
  };
  return {
    canonical,
    detail,
    applicant: {
      firstName: "Wasif",
      lastName: "Khan",
      email: "wasif@example.com",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
    resume: {
      id: "drive:resume-123",
      source: "drive",
      name: "Wasif Khan - Resume.pdf",
      mimeType: "application/pdf",
      webViewLink: null,
    },
  };
}

describe("redact()", () => {
  it("masks email local-parts but preserves the domain", () => {
    const masked = TEST_ONLY.redact("wasif@example.com");
    assert.notEqual(masked, "wasif@example.com");
    assert.match(masked, /•+@example\.com$/);
  });

  it("masks short strings entirely", () => {
    assert.equal(TEST_ONLY.redact("xy"), "••");
  });
});

describe("runApplication", () => {
  it("emits a Greenhouse preview plan with the redacted email field and a skipped submit", async () => {
    const inputs = makeInputs("greenhouse");
    const probe = async () => ({
      outcome: "deferred" as const,
      reason: "Gmail confirmation lookup is unavailable.",
      channelsChecked: ["wire-level-submit"] as ApplicationValidationChannel[],
      evidence: null as ApplicationValidationEvidence | null,
    });
    const out = await runApplication(inputs, probe);

    // Locate the email step.
    const emailStep = out.steps.find(
      (s) =>
        s.detail?.kind === "field" &&
        s.detail.fieldId === "email",
    );
    assert.ok(emailStep);
    assert.equal(emailStep!.status, "passed");
    assert.ok(
      (emailStep!.detail as { displayValue: string }).displayValue.includes("•"),
    );

    // Resume step must surface the filename in the display value.
    const resumeStep = out.steps.find((s) => s.stage === "resolving_resume");
    assert.ok(resumeStep);
    assert.equal(resumeStep!.status, "passed");
    assert.match(
      (resumeStep!.detail as { displayValue: string }).displayValue,
      /Resume/,
    );

    // The submit step must be skipped, never passed.
    const submitStep = out.steps.find((s) => s.stage === "submitting");
    assert.ok(submitStep);
    assert.equal(submitStep!.status, "skipped");

    // Validation result is the probe's verdict.
    assert.equal(out.validation.outcome, "deferred");
    assert.equal(out.validation.evidence, null);
  });

  it("marks the validation step as 'passed' (verified) when the probe finds confirmation", async () => {
    const inputs = makeInputs("lever");
    const probe = async () => ({
      outcome: "verified" as const,
      reason: "Found confirmation email.",
      channelsChecked: ["gmail-confirmation"] as ApplicationValidationChannel[],
      evidence: {
        channel: "gmail-confirmation" as const,
        headline: "Application received",
        observedAt: "2026-05-14T00:00:00Z",
        externalId: "msg-1",
      },
    });
    const out = await runApplication(inputs, probe);
    const finalStep = out.steps[out.steps.length - 1]!;
    // Final step is the validation summary the runner appends.
    assert.equal(finalStep.detail?.kind, "action");
    if (finalStep.detail?.kind === "action") {
      assert.equal(finalStep.detail.actionId, "validate-server-response");
    }
    assert.equal(finalStep.status, "passed");
    assert.equal(out.validation.outcome, "verified");
    assert.ok(out.validation.evidence);
  });

  it("streams every field-level plan step through the progress callback", async () => {
    const inputs = makeInputs("greenhouse");
    const streamed: string[] = [];
    const probe = async () => ({
      outcome: "deferred" as const,
      reason: "Gmail confirmation lookup is unavailable.",
      channelsChecked: ["wire-level-submit"] as ApplicationValidationChannel[],
      evidence: null as ApplicationValidationEvidence | null,
    });

    const out = await runApplication(inputs, probe, async (step) => {
      streamed.push(step.label);
    });

    assert.deepEqual(streamed, out.steps.map((s) => s.label));
    assert.ok(streamed.some((label) => label.startsWith("First name:")));
    assert.ok(streamed.some((label) => label.startsWith("Last name:")));
    assert.ok(streamed.some((label) => label.startsWith("Attaching resume:")));
  });

  it("rewrites an 'unverified' probe to 'deferred' on the preview surface — no submission happened, so 'Submitted but unverified' would be a lie", async () => {
    const inputs = makeInputs("ashby");
    const probe = async () => ({
      outcome: "unverified" as const,
      reason: "No matching email yet.",
      channelsChecked: ["wire-level-submit", "gmail-confirmation"] as ApplicationValidationChannel[],
      evidence: null as ApplicationValidationEvidence | null,
    });
    const out = await runApplication(inputs, probe);
    const finalStep = out.steps[out.steps.length - 1]!;
    // The preview runner never issues a provider POST; an "unverified"
    // verdict from Gmail must be surfaced as "deferred" (= "Verification
    // unavailable") rather than "Submitted but unverified".
    assert.equal(finalStep.status, "skipped");
    assert.equal(out.validation.outcome, "deferred");
    assert.match(out.validation.reason, /preview/i);
  });

  it("handles missing resume as `requires_user_input` rather than fabricating a value", async () => {
    const inputs = makeInputs("greenhouse");
    inputs.resume = null;
    const out = await runApplication(inputs, async () => ({
      outcome: "deferred" as const,
      reason: "Gmail confirmation lookup is unavailable.",
      channelsChecked: [],
      evidence: null,
    }));
    const resumeStep = out.steps.find((s) => s.stage === "resolving_resume");
    assert.ok(resumeStep);
    assert.equal(resumeStep!.status, "requires_user_input");
  });

  it("captures the probe's thrown error as a failed validation", async () => {
    const inputs = makeInputs("greenhouse");
    const probe = async () => {
      throw new Error("network down");
    };
    const out = await runApplication(inputs, probe);
    assert.equal(out.validation.outcome, "failed");
    assert.match(out.validation.reason, /network down/);
    const finalStep = out.steps[out.steps.length - 1]!;
    assert.equal(finalStep.status, "failed");
  });
});
