import type {
  ApplicationDocumentRef,
  ApplicationProgressStep,
  ApplicationStepDetail,
  ApplicationValidationChannel,
  ApplicationValidationEvidence,
  ApplicationValidationResult,
  CanonicalJob,
  JobCustomQuestion,
  JobDetail,
  JobProviderId,
} from "@waz/contracts";

import type { AppConfig } from "../../config.js";

/**
 * Application execution runner.
 *
 * Maps the apply flow to an explicit, ordered plan that mirrors what
 * a human (or, eventually, a real provider-API integration) would do:
 *
 *   1. Open the application page.
 *   2. Fill the applicant's contact fields (first/last/email/phone…).
 *   3. Answer work-authorization + EEO when present, defaulting to
 *      "Prefer not to answer" rather than inventing personal data.
 *   4. Attach the resolved resume.
 *   5. Answer provider-declared custom questions where Wasif has a
 *      stored preference; pause for input otherwise.
 *   6. "Click submit" — this runner is the *preview* execution
 *      surface: it records the submit stage as `status: "skipped"`
 *      with a fixed note and NEVER claims success without evidence.
 *      The real wire submit lives on two other paths now, both of
 *      which bypass this runner entirely when active:
 *        - the wire-POST path authorized by ADR-0017, and
 *        - the browser-driver path authorized by ADR-0018.
 *      Both are gated by `JOB_BOARDS_LIVE=true`; with live mode off
 *      the operator still gets this visible "what would be sent"
 *      surface and no third-party traffic.
 *   7. Validate the submission via the post-submit layer.
 *
 * Even in the live-mode paths, the rest of the plan, the value
 * masking, and the validation layer all run identically — the only
 * thing that differs is whether the terminal "Click submit" step is
 * recorded as `skipped` (this runner) or as the outcome of the actual
 * wire / browser interaction.
 *
 * Provider handlers (`buildPlan`) live below. Adding a new provider
 * means adding another `case` and a per-provider list of fields the
 * provider would expect. The runner stays uniform.
 */

/** Resolved input the runner needs to build a plan. */
export interface RunnerInputs {
  /** The canonical job (used for job-snapshot logging). */
  canonical: CanonicalJob;
  /** The provider-side detail (used for custom-question discovery). */
  detail: JobDetail | null;
  /** The applicant profile from config — non-secret personal data. */
  applicant: AppConfig["applicant"];
  /** The resume reference resolved upstream (Drive lookup / override). */
  resume: ApplicationDocumentRef | null;
}

/** What the runner emits. The caller persists this onto the record. */
export interface RunnerOutcome {
  /** Final ordered progress trail; what the UI renders. */
  steps: ApplicationProgressStep[];
  /** Post-submit validation verdict. Always populated. */
  validation: ApplicationValidationResult;
}

/** Stable handle for the per-provider validator a caller can inject. */
export type ValidationProbe = (
  inputs: RunnerInputs,
) => Promise<{
  outcome: ApplicationValidationResult["outcome"];
  reason: string;
  evidence: ApplicationValidationEvidence | null;
  channelsChecked: ApplicationValidationChannel[];
}>;

export type ApplicationProgressCallback = (
  step: ApplicationProgressStep,
) => void | Promise<void>;

const PREVIEW_SUBMIT_SKIP_REASON =
  "Preview execution path only: no provider POST was issued. Live " +
  "wire/browser submit paths run outside this runner when enabled.";

/**
 * Execute the plan for one canonical job. Validation is delegated to
 * `validate`, which is provided by `JobsService`. Pure-function shape
 * keeps the runner deterministic and easy to test.
 */
export async function runApplication(
  inputs: RunnerInputs,
  validate: ValidationProbe,
  onProgress?: ApplicationProgressCallback,
): Promise<RunnerOutcome> {
  const provider = inputs.canonical.primaryProvider;
  const plan = buildPlan(provider, inputs);
  const steps: ApplicationProgressStep[] = [];
  for (const step of plan) {
    steps.push(step);
    await onProgress?.(step);
  }
  // This runner is the *preview* surface — its terminal "Click submit"
  // is always recorded as `skipped` with the preview note. That means
  // no provider POST was issued at this layer. Run the Gmail validator
  // anyway (it may match an earlier real submission), but if it does
  // NOT find a confirmation we must NOT label the result as
  // "Submitted but unverified" — that implies a submission this runner
  // never made. We override the unverified verdict to `deferred` with
  // an honest preview-only note in that case.
  let validation: ApplicationValidationResult;
  try {
    const probe = await validate(inputs);
    if (probe.outcome === "unverified") {
      validation = {
        outcome: "deferred",
        reason:
          "Preview execution path only — no provider POST was issued, " +
          "so no confirmation is expected. Re-run with live mode enabled " +
          "to submit.",
        channelsChecked: probe.channelsChecked,
        evidence: probe.evidence,
        at: new Date().toISOString(),
      };
    } else {
      validation = {
        outcome: probe.outcome,
        reason: probe.reason,
        channelsChecked: probe.channelsChecked,
        evidence: probe.evidence,
        at: new Date().toISOString(),
      };
    }
  } catch (err) {
    validation = {
      outcome: "failed",
      reason:
        err instanceof Error
          ? `Validator threw: ${err.message}`
          : "Validator threw.",
      channelsChecked: [],
      evidence: null,
      at: new Date().toISOString(),
    };
  }
  // Append the validation step at the end of the trail so the
  // operator can see what was checked alongside the field-level steps.
  const validationStep: ApplicationProgressStep = {
    stage: "submitted",
    label: validationStepLabel(validation.outcome),
    status: validationStepStatus(validation.outcome),
    at: validation.at,
    note: validation.reason,
    detail: {
      kind: "action",
      actionId: "validate-server-response",
    },
  };
  steps.push(validationStep);
  await onProgress?.(validationStep);
  return { steps, validation };
}

/**
 * Build the ordered plan a provider's web form (or API) would expect.
 * Each step is recorded at its terminal status — we are not pretending
 * to drive a real browser, so there is no "running" intermediate.
 * Steps that intentionally do nothing in this slice are emitted as
 * `skipped` with a clear note (the submit click is the canonical
 * example).
 */
export function buildPlan(
  provider: JobProviderId,
  inputs: RunnerInputs,
): ApplicationProgressStep[] {
  switch (provider) {
    case "greenhouse":
      return buildGreenhousePlan(inputs);
    case "lever":
      return buildLeverPlan(inputs);
    case "ashby":
      return buildAshbyPlan(inputs);
    case "remotive":
      return buildRemotivePlan(inputs);
    case "remoteok":
      return buildRemoteOkPlan(inputs);
    case "himalayas":
      return buildExternalDiscoveryPlan(inputs, "Himalayas");
    case "jobicy":
      return buildExternalDiscoveryPlan(inputs, "Jobicy");
    case "arbeitnow":
      return buildExternalDiscoveryPlan(inputs, "Arbeitnow");
  }
}

function buildExternalDiscoveryPlan(
  inputs: RunnerInputs,
  sourceName: string,
): ApplicationProgressStep[] {
  const steps: ApplicationProgressStep[] = [];
  const now = new Date().toISOString();
  pushPreparing(steps, now, `${sourceName} listing`);
  pushApplicantFields(steps, now, inputs.applicant);
  pushResumeStep(steps, now, inputs.resume);
  steps.push({
    stage: "submitting",
    label: "Open external application link",
    status: "requires_user_input",
    at: now,
    note: `${sourceName} is a discovery source; the final application happens on the linked employer form.`,
    detail: { kind: "action", actionId: "open-external-apply" },
  });
  return steps;
}

function buildGreenhousePlan(inputs: RunnerInputs): ApplicationProgressStep[] {
  const steps: ApplicationProgressStep[] = [];
  const now = new Date().toISOString();
  pushPreparing(steps, now, "Greenhouse application form");
  pushApplicantFields(steps, now, inputs.applicant);
  pushWorkAuth(steps, now);
  steps.push(
    fieldStep(now, "phone", "Phone", inputs.applicant.phone, { redact: false }),
  );
  steps.push(
    fieldStep(now, "linkedin", "LinkedIn", inputs.applicant.linkedinUrl, {
      redact: false,
    }),
  );
  pushResumeStep(steps, now, inputs.resume);
  if (inputs.detail) {
    pushCustomQuestions(steps, now, inputs.detail.customQuestions);
  }
  pushEeoDefaults(steps, now);
  pushSubmitDeferred(steps, now);
  return steps;
}

function buildLeverPlan(inputs: RunnerInputs): ApplicationProgressStep[] {
  const steps: ApplicationProgressStep[] = [];
  const now = new Date().toISOString();
  pushPreparing(steps, now, "Lever application form");
  pushApplicantFields(steps, now, inputs.applicant);
  steps.push(
    fieldStep(now, "phone", "Phone", inputs.applicant.phone, { redact: false }),
  );
  pushResumeStep(steps, now, inputs.resume);
  steps.push({
    stage: "packaging",
    label: "Cover letter: omitted",
    status: "skipped",
    at: now,
    note: "No cover letter configured in profile.",
    detail: { kind: "field", fieldId: "cover-letter", fieldLabel: "Cover letter", displayValue: "—", redacted: false },
  });
  pushSubmitDeferred(steps, now);
  return steps;
}

function buildAshbyPlan(inputs: RunnerInputs): ApplicationProgressStep[] {
  const steps: ApplicationProgressStep[] = [];
  const now = new Date().toISOString();
  pushPreparing(steps, now, "Ashby application form");
  pushApplicantFields(steps, now, inputs.applicant);
  steps.push(
    fieldStep(now, "phone", "Phone", inputs.applicant.phone, { redact: false }),
  );
  pushResumeStep(steps, now, inputs.resume);
  pushEeoDefaults(steps, now);
  pushSubmitDeferred(steps, now);
  return steps;
}

function buildRemotivePlan(inputs: RunnerInputs): ApplicationProgressStep[] {
  const steps: ApplicationProgressStep[] = [];
  const now = new Date().toISOString();
  pushPreparing(steps, now, "Remotive listing");
  pushApplicantFields(steps, now, inputs.applicant);
  pushResumeStep(steps, now, inputs.resume);
  steps.push({
    stage: "submitting",
    label: "Open external application link",
    status: "requires_user_input",
    at: now,
    note:
      "Remotive is a discovery source; the final application happens on the linked employer form.",
    detail: { kind: "action", actionId: "open-external-apply" },
  });
  return steps;
}

function buildRemoteOkPlan(inputs: RunnerInputs): ApplicationProgressStep[] {
  const steps: ApplicationProgressStep[] = [];
  const now = new Date().toISOString();
  pushPreparing(steps, now, "RemoteOK listing");
  pushApplicantFields(steps, now, inputs.applicant);
  pushResumeStep(steps, now, inputs.resume);
  steps.push({
    stage: "submitting",
    label: "Open external application link",
    status: "requires_user_input",
    at: now,
    note:
      "RemoteOK is a discovery source; the final application happens on the linked employer form.",
    detail: { kind: "action", actionId: "open-external-apply" },
  });
  return steps;
}

function pushPreparing(
  steps: ApplicationProgressStep[],
  at: string,
  surface: string,
): void {
  steps.push({
    stage: "preparing",
    label: `Opening ${surface}`,
    status: "done",
    at,
    detail: { kind: "action", actionId: "open-form" },
  });
}

function pushApplicantFields(
  steps: ApplicationProgressStep[],
  at: string,
  applicant: AppConfig["applicant"],
): void {
  steps.push(
    fieldStep(at, "first-name", "First name", applicant.firstName, {
      redact: false,
    }),
  );
  steps.push(
    fieldStep(at, "last-name", "Last name", applicant.lastName, {
      redact: false,
    }),
  );
  steps.push(
    fieldStep(at, "email", "Email", applicant.email, { redact: true }),
  );
}

function pushWorkAuth(steps: ApplicationProgressStep[], at: string): void {
  // Wasif's stored preference for work auth defaults to "decline-to-state".
  // The runner never invents a US-/EU-specific answer — operator must
  // configure it explicitly.
  steps.push({
    stage: "packaging",
    label: "Work authorization: Prefer not to say",
    status: "passed",
    at,
    note: "No explicit work-authorization preference configured; defaulting to decline-to-state.",
    detail: {
      kind: "field",
      fieldId: "work-auth",
      fieldLabel: "Work authorization",
      displayValue: "Prefer not to say",
      redacted: false,
    },
  });
}

function pushResumeStep(
  steps: ApplicationProgressStep[],
  at: string,
  resume: ApplicationDocumentRef | null,
): void {
  if (!resume) {
    steps.push({
      stage: "resolving_resume",
      label: "Attaching resume: (missing)",
      status: "requires_user_input",
      at,
      note: "No resume reference resolved. Connect Drive or upload a resume.",
      detail: {
        kind: "field",
        fieldId: "resume",
        fieldLabel: "Resume",
        displayValue: "(missing)",
        redacted: false,
      },
    });
    return;
  }
  steps.push({
    stage: "resolving_resume",
    label: `Attaching resume: ${resume.name}`,
    status: "passed",
    at,
    note: resume.source === "drive" ? "Resolved from Drive." : `Source: ${resume.source}.`,
    detail: {
      kind: "field",
      fieldId: "resume",
      fieldLabel: "Resume",
      displayValue: resume.name,
      redacted: false,
    },
  });
}

function pushCustomQuestions(
  steps: ApplicationProgressStep[],
  at: string,
  questions: JobCustomQuestion[],
): void {
  if (questions.length === 0) return;
  for (const q of questions) {
    // No stored preference path for free-form / select questions yet.
    // Required questions pause; optional ones are skipped.
    const required = Boolean(q.required);
    steps.push({
      stage: "packaging",
      label: `${q.label}: ${required ? "(needs input)" : "(skipped)"}`,
      status: required ? "requires_user_input" : "skipped",
      at,
      note: required
        ? "Required question; no stored preference. Pause for operator input."
        : "Optional question; left blank.",
      detail: {
        kind: "field",
        fieldId: q.id,
        fieldLabel: q.label,
        displayValue: required ? "(needs input)" : "(skipped)",
        redacted: false,
      },
    });
  }
}

function pushEeoDefaults(steps: ApplicationProgressStep[], at: string): void {
  for (const [id, label] of [
    ["gender", "Gender"],
    ["race", "Race / ethnicity"],
    ["veteran", "Veteran status"],
    ["disability", "Disability status"],
  ] as const) {
    steps.push({
      stage: "packaging",
      label: `${label}: Prefer not to say`,
      status: "passed",
      at,
      note: "Default EEO answer per profile preference.",
      detail: {
        kind: "field",
        fieldId: id,
        fieldLabel: label,
        displayValue: "Prefer not to say",
        redacted: false,
      },
    });
  }
}

function pushSubmitDeferred(
  steps: ApplicationProgressStep[],
  at: string,
): void {
  steps.push({
    stage: "submitting",
    label: "Click submit",
    status: "skipped",
    at,
    note: PREVIEW_SUBMIT_SKIP_REASON,
    detail: { kind: "action", actionId: "click-submit" },
  });
}

function fieldStep(
  at: string,
  fieldId: string,
  fieldLabel: string,
  rawValue: string | null,
  opts: { redact: boolean },
): ApplicationProgressStep {
  if (!rawValue) {
    return {
      stage: "packaging",
      label: `${fieldLabel}: (not configured)`,
      status: "skipped",
      at,
      detail: {
        kind: "field",
        fieldId,
        fieldLabel,
        displayValue: "(not configured)",
        redacted: false,
      },
    };
  }
  const display = opts.redact ? redact(rawValue) : rawValue;
  return {
    stage: "packaging",
    label: `${fieldLabel}: ${display}`,
    status: "passed",
    at,
    detail: {
      kind: "field",
      fieldId,
      fieldLabel,
      displayValue: display,
      redacted: opts.redact,
    },
  };
}

/**
 * Mask a value for display in the execution log. The audit log
 * records the same masked form — the raw value never leaves the
 * applicant config.
 */
function redact(value: string): string {
  if (!value) return "";
  if (value.includes("@")) {
    const [local, domain = ""] = value.split("@", 2);
    if (!local || local.length <= 2) return `••@${domain}`;
    return `${local.slice(0, 2)}${"•".repeat(Math.max(2, local.length - 2))}@${domain}`;
  }
  if (value.length <= 4) return "•".repeat(value.length);
  return `${value.slice(0, 2)}${"•".repeat(Math.max(2, value.length - 4))}${value.slice(-2)}`;
}

function validationStepLabel(
  outcome: ApplicationValidationResult["outcome"],
): string {
  switch (outcome) {
    case "verified":
      return "Confirmation verified";
    case "unverified":
      return "Submitted but unverified";
    case "deferred":
      return "Verification unavailable";
    case "failed":
      return "Validation failed";
    case "unsupported":
      return "Validation unavailable";
  }
}

function validationStepStatus(
  outcome: ApplicationValidationResult["outcome"],
): ApplicationProgressStep["status"] {
  switch (outcome) {
    case "verified":
      return "passed";
    case "unverified":
      return "requires_user_input";
    case "deferred":
      return "skipped";
    case "failed":
      return "failed";
    case "unsupported":
      return "skipped";
  }
}

/** Exported for tests; not part of the runner's public surface. */
export const TEST_ONLY = {
  redact,
  buildGreenhousePlan,
  buildLeverPlan,
  buildAshbyPlan,
};
