import { randomUUID } from "node:crypto";

import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPreparationRequest,
  ApplicationProgressStep,
  ApplicationRecord,
  ApplicationSubmissionResponse,
  ApplyCanonicalRequest,
  ApplyCanonicalResponse,
  CanonicalJob,
  JobDetail,
} from "@waz/contracts";

import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../errors.js";

import { runApplication } from "./application-runner.js";
import {
  DEFAULT_BROWSER_APPLY_CONFIG,
  type BrowserApplyInput,
} from "./browser-apply-port.js";
import { matchesDismissRule } from "./dismiss-rules.js";
import { parseJobId } from "./_jobid.js";
import {
  buildNeedsReviewProgress,
  buildSeededProgress,
  failProgress,
} from "./_progress.js";
import {
  allowJobsAction,
  type JobsContext,
} from "./_service-deps.js";
import { fetchResumeBytes, resolveResumeRef } from "./service-preparation.js";
import { validationProbe } from "./service-status.js";

/**
 * Stage a prepared application. Per ADR-0010 this is **low-risk and
 * does NOT require a fresh approval** — the operator's apply click
 * is the consent. With `JOB_BOARDS_LIVE=false` (default) this method
 * records the deferral and emits a `submission-deferred` audit entry;
 * with `JOB_BOARDS_LIVE=true` it may invoke the real provider POST
 * authorized by ADR-0017 (the audit entry then carries the actual
 * provider response shape).
 *
 * `approvalId` is accepted for backward-compatibility with the
 * pre-ADR-0010 contract shape but is no longer required and no
 * longer creates an approval. Callers SHOULD omit it.
 */
export async function submitApplication(
  ctx: JobsContext,
  appId: string,
  _approvalId?: string | undefined,
): Promise<ApplicationSubmissionResponse> {
  allowJobsAction("jobs.application.submit");
  const pkg = ctx.packages.get(appId);
  if (!pkg) throw new NotFoundError(`Application "${appId}" not found.`);
  if (!pkg.inputs.consent.authorizesSubmission) {
    throw new ForbiddenError(
      "Application package is missing consent.authorizesSubmission=true.",
    );
  }
  // pkg.jobId already includes the provider prefix
  // (e.g. "lever:lv-..."), so the canonical audit target is
  // `jobs:${pkg.jobId}` — matches the listing/detail format above.
  const submitTarget = `jobs:${pkg.jobId}`;

  // Fixture / dummy mode — `JOB_BOARDS_LIVE=false`. Keep the
  // pre-ADR-0017 behaviour: record a `submission-deferred` audit
  // entry, do not touch the wire. Tests rely on this path.
  if (!ctx.config.jobs.liveFetch) {
    const reason =
      "Submission staged: JOB_BOARDS_LIVE=false. Per ADR-0017 the " +
      "wire POST is gated on live mode; fixture/dummy mode never " +
      "issues a network call.";
    const transitionEntry = ctx.audit.append({
      actor: "backend.services.jobs.applications",
      actionClass: "jobs.application.submit",
      riskClass: "low",
      reversibility: "irreversible",
      target: submitTarget,
      outcome: "partial",
      detail: {
        appId: pkg.id,
        stage: "submission_deferred",
        dummyMode: pkg.dummyMode,
        reason,
      },
    });
    const next = ctx.updatePackage(pkg.id, {
      state: "submission-deferred",
      updatedAt: new Date().toISOString(),
      lastTransitionAuditId: transitionEntry.id,
    });
    return {
      package: next,
      submitted: false,
      auditId: transitionEntry.id,
      reason,
      wire: {
        attempted: false,
        provider: null,
        endpointShape: null,
        httpStatus: null,
        reason,
      },
    };
  }

  // Live mode (ADR-0017). Build the provider input, run the wire
  // POST, audit the structured outcome, transition the package.
  const provider = ctx.providers.get(pkg.provider);
  if (!provider) {
    throw new NotFoundError(`Unknown provider "${pkg.provider}".`);
  }
  const { externalId } = parseJobId(pkg.jobId);
  const resumeBlob = await fetchResumeBytes(ctx, pkg.inputs.resume);
  const coverBlob = await fetchResumeBytes(ctx, pkg.inputs.coverLetter);
  const wire = await provider.submitApplication({
    externalId,
    contact: pkg.inputs.contact,
    resume: { bytes: resumeBlob, ref: pkg.inputs.resume },
    coverLetter: { bytes: coverBlob, ref: pkg.inputs.coverLetter },
    customAnswers: pkg.inputs.customAnswers,
  });
  const transitionEntry = ctx.audit.append({
    actor: "backend.services.jobs.applications",
    actionClass: "jobs.application.submit",
    riskClass: "low",
    reversibility: "irreversible",
    target: submitTarget,
    outcome: wire.ok ? "success" : "failure",
    detail: {
      appId: pkg.id,
      stage: wire.ok ? "submitted" : "submission_failed",
      dummyMode: false,
      wire: {
        provider: pkg.provider,
        endpointShape: wire.endpointShape,
        httpStatus: wire.httpStatus,
      },
      reason: wire.reason,
    },
  });
  const next = ctx.updatePackage(pkg.id, {
    state: wire.ok ? "submitted" : "submission-failed",
    updatedAt: new Date().toISOString(),
    lastTransitionAuditId: transitionEntry.id,
  });
  return {
    package: next,
    submitted: wire.ok,
    auditId: transitionEntry.id,
    reason: wire.reason,
    wire: {
      attempted: true,
      provider: pkg.provider,
      endpointShape: wire.endpointShape,
      httpStatus: wire.httpStatus,
      reason: wire.reason,
    },
  };
}

/**
 * One-click apply against a canonical job (ADR-0010). Idempotent at
 * the DB layer: a `UNIQUE(canonical_job_id)` constraint guarantees
 * at most one live record per canonical job, regardless of how many
 * concurrent callers race the endpoint.
 *
 * Flow:
 *   1. Re-read the canonical job; 404 if missing.
 *   2. Short-circuit if a record already exists for this canonical
 *      job (or idempotency key).
 *   3. Validate prerequisites (resume + applicant email). Missing
 *      → durable `needs_user_review` row carrying the reason.
 *   4. Build the per-provider preparation input (primary sighting
 *      wins), prepare the package, atomically claim the durable row.
 *   5. Run the configured execution path (preview when live mode is
 *      off; ADR-0017 wire-submit / ADR-0018 browser-submit when live
 *      mode is on). No approval gate per ADR-0010.
 *   6. Persist `status: "applied"` and return.
 */
export async function applyCanonical(
  ctx: JobsContext,
  canonicalJobId: string,
  request: ApplyCanonicalRequest,
): Promise<ApplyCanonicalResponse> {
  allowJobsAction("jobs.application.apply");
  const canonical = ctx.canonical.read(canonicalJobId);
  if (!canonical) {
    throw new NotFoundError(`Canonical job "${canonicalJobId}" not found.`);
  }
  const idempotencyKey =
    request.idempotencyKey?.trim() ||
    `apply:${canonicalJobId}`;

  // ADR-0014: a standing rule blocks the canonical row from the
  // active feed, but never blocks an explicit apply click. If the
  // user reached this endpoint directly (URL, command, restored
  // history row), proceed and emit a warning. We do NOT auto-remove
  // the rule — the user can do that explicitly from the history.
  const activeRules = ctx.rules.listAll();
  const ruleMatch = matchesDismissRule(activeRules, canonical);
  const ruleOverrideWarnings: string[] = ruleMatch
    ? [
        `Applied despite standing rule "${ruleMatch.kind}=${ruleMatch.displayValue}". ` +
          `The rule still blocks this employer in the active feed.`,
      ]
    : [];

  const existing =
    ctx.attempts.findByIdempotencyKey(idempotencyKey) ??
    ctx.attempts.findByCanonical(canonicalJobId);
  if (existing) {
    const driven = shortCircuitExisting(existing);
    return {
      record: driven.record,
      created: false,
      warnings: ruleOverrideWarnings,
      reason: driven.reason,
      timestamp: new Date().toISOString(),
    };
  }

  const primarySource = canonical.sources[0];
  if (!primarySource) {
    throw new ValidationError(
      `Canonical job "${canonicalJobId}" has no provider sighting.`,
    );
  }

  // Resume lookup + validation. Missing data → durable
  // needs_user_review record (the apply click still produces a row
  // so the UI can show what to fix).
  const resume = await resolveResumeRef(ctx, request.resume);
  const profile = ctx.config.applicant;
  const missing: string[] = [];
  if (!profile.email) missing.push("applicant email");
  if (!resume) missing.push("resume");

  if (missing.length > 0) {
    const claim = claimNeedsReview(
      ctx,
      canonical,
      primarySource,
      idempotencyKey,
      `Missing required application data: ${missing.join(", ")}.`,
    );
    ctx.attempts.update(claim.record.id, {
      progressSteps: buildNeedsReviewProgress(
        missing,
        claim.record.progressSteps,
      ),
    });
    const refreshed = ctx.attempts.get(claim.record.id);
    const out = refreshed ?? claim.record;
    return {
      record: out,
      created: claim.created,
      warnings: ruleOverrideWarnings,
      reason: out.statusReason ?? "Missing required data.",
      timestamp: new Date().toISOString(),
    };
  }

  // Build the prepare input + provider preview, then claim and submit
  // in one go — no operator confirm needed per ADR-0010.
  const prepInput: ApplicationPreparationRequest = {
    jobId: primarySource.jobId,
    contact: {
      firstName: profile.firstName,
      lastName: profile.lastName,
      email: profile.email,
      phone: profile.phone,
      location: profile.location,
      linkedinUrl: profile.linkedinUrl,
      portfolioUrl: profile.portfolioUrl,
      githubUrl: profile.githubUrl,
    },
    resume,
    coverLetter: null,
    workAuthorization: "decline-to-state",
    preferredLocation: null,
    customAnswers: [],
    source: "waz-apply",
    referral: null,
    eeo: null,
    consent: { reviewed: true, authorizesSubmission: true },
  };
  // Seed the four-step progress trail so the row already carries
  // "preparing → resolving resume → packaging → submitting" the
  // moment it is claimed. The terminal step transitions to its
  // final state below; everything before "submitting" is already
  // done by the time the claim succeeds.
  const seededProgress = buildSeededProgress();
  const prepared = await ctx.prepareApplication(prepInput);
  const claim = ctx.attempts.claim({
    canonicalJobId,
    sourceProvider: primarySource.provider,
    sourceExternalId: primarySource.externalId,
    sourceJobId: primarySource.jobId,
    package: prepared.package,
    idempotencyKey,
    resumeRef: resume,
    progressSteps: seededProgress,
  });
  if (!claim.created) {
    // Concurrent click won the race. The winner's row is authoritative;
    // discard our newly-prepared (low-risk dummy) package and return
    // the existing record.
    const driven = shortCircuitExisting(claim.record);
    return {
      record: driven.record,
      created: false,
      warnings: [...ruleOverrideWarnings, ...prepared.warnings],
      reason: driven.reason,
      timestamp: new Date().toISOString(),
    };
  }
  try {
    // 5a. Browser-driver path (ADR-0018). Runs first when the
    //     driver is enabled AND live mode is on AND a valid
    //     allowlisted posting URL is on the canonical row. The
    //     driver streams progress events; we persist each tick so
    //     the frontend's poll sees live progress.
    //
    //     A single retry is allowed for transient outcomes
    //     (`timeout`, `submit-failed`). Outcomes that signal a
    //     structural mismatch with the page (`form-not-detected`,
    //     `disallowed-host`, `driver-unavailable`) are NOT retried
    //     — re-driving the same URL will fail the same way.
    let browserOutcome = await maybeRunBrowserApply(
      ctx,
      claim.record.id,
      canonical,
      resume,
    );
    if (
      browserOutcome &&
      (browserOutcome.outcome === "timeout" ||
        browserOutcome.outcome === "submit-failed")
    ) {
      const retrySeparator: ApplicationProgressStep = {
        stage: "preparing",
        label: `Retrying after ${browserOutcome.outcome === "timeout" ? "timeout" : "submit failure"}`,
        status: "active",
        at: new Date().toISOString(),
        note: "One retry allowed for transient browser failures.",
        detail: { kind: "action", actionId: "browser-retry" },
      };
      const priorSteps = browserOutcome.steps;
      const retry = await maybeRunBrowserApply(
        ctx,
        claim.record.id,
        canonical,
        resume,
      );
      if (retry) {
        browserOutcome = {
          ...retry,
          steps: [...priorSteps, retrySeparator, ...retry.steps],
        };
      }
    }
    if (browserOutcome && browserOutcome.outcome === "captcha_blocked") {
      ctx.attempts.update(claim.record.id, {
        status: "needs_user_action",
        needsUserReviewReason: browserOutcome.reason,
        progressSteps: browserOutcome.steps,
        completed: true,
      });
      const refreshed = ctx.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: browserOutcome.reason,
        timestamp: new Date().toISOString(),
      };
    }
    if (browserOutcome && browserOutcome.outcome === "auth_blocked") {
      ctx.attempts.update(claim.record.id, {
        status: "needs_user_action",
        needsUserReviewReason: browserOutcome.reason,
        progressSteps: browserOutcome.steps,
        completed: true,
      });
      const refreshed = ctx.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: browserOutcome.reason,
        timestamp: new Date().toISOString(),
      };
    }
    if (browserOutcome && browserOutcome.outcome === "disallowed-host") {
      // The posting routes its apply through a custom employer portal
      // (e.g. `instacart.careers`) instead of a Greenhouse/Lever/Ashby
      // embedding host. The wire-POST fallback is structurally
      // incapable of succeeding here — it talks to the ATS's own
      // submission endpoint, which doesn't own this posting's
      // submission. Skip the wire-POST entirely (otherwise the operator
      // sees a misleading "401" right after the host-allowlist refusal)
      // and route to `needs_user_action` so the apply is completed
      // manually. Once Pass 1 Slice 5 lands, the screencast widget will
      // pick this up as a first-class flow.
      ctx.attempts.update(claim.record.id, {
        status: "needs_user_action",
        needsUserReviewReason: browserOutcome.reason,
        progressSteps: browserOutcome.steps,
        completed: true,
      });
      const refreshed = ctx.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: browserOutcome.reason,
        timestamp: new Date().toISOString(),
      };
    }
    if (
      browserOutcome &&
      browserOutcome.outcome === "manual-review-required"
    ) {
      ctx.attempts.update(claim.record.id, {
        status: "needs_user_review",
        needsUserReviewReason: browserOutcome.reason,
        progressSteps: browserOutcome.steps,
        completed: true,
      });
      const refreshed = ctx.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: browserOutcome.reason,
        timestamp: new Date().toISOString(),
      };
    }
    if (browserOutcome && browserOutcome.outcome === "submitted") {
      // Browser confirmed a submit (with or without a confirmation
      // page). Run Gmail validation as a secondary signal so the
      // verdict carries the strongest evidence available.
      const detail = await lookupDetailForRunner(ctx, primarySource.jobId);
      const gmailProbe = await validationProbe(ctx)({
        canonical,
        detail,
        applicant: ctx.config.applicant,
        resume,
      });
      const channels = [
        ...gmailProbe.channelsChecked,
        "confirmation-page" as const,
      ];
      const validation = {
        outcome:
          gmailProbe.outcome === "verified"
            ? ("verified" as const)
            : browserOutcome.confirmationEvidence
              ? ("verified" as const)
              : ("unverified" as const),
        reason:
          gmailProbe.outcome === "verified"
            ? gmailProbe.reason
            : browserOutcome.confirmationEvidence
              ? browserOutcome.confirmationEvidence.headline
              : "Submitted via browser; no confirmation evidence yet.",
        channelsChecked: channels,
        evidence:
          gmailProbe.evidence ?? browserOutcome.confirmationEvidence,
        at: new Date().toISOString(),
      };
      ctx.attempts.update(claim.record.id, {
        status: "applied",
        progressSteps: browserOutcome.steps,
        validation,
        completed: true,
      });
      const refreshed = ctx.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: validation.reason,
        timestamp: new Date().toISOString(),
      };
    }

    // 5b. Browser was attempted but did not submit, did not block on
    //     CAPTCHA/auth, and was already retried where retry was
    //     meaningful. The synthetic preview runner CANNOT honestly
    //     report on a failed real attempt — it would fabricate
    //     "First name: …, Email: …, Click submit (skipped)" steps for
    //     a form that was never found and a submit that never
    //     happened. Instead, attempt a real wire-POST as the last
    //     fallback (ADR-0017) when live mode is on, then mark
    //     `failed` if that also did not submit. No fall-through to
    //     `runApplication`.
    if (browserOutcome) {
      if (ctx.config.jobs.liveFetch) {
        let submission: ApplicationSubmissionResponse | null = null;
        let submissionError: string | null = null;
        try {
          submission = await ctx.submitApplication(
            prepared.package.id,
            undefined,
          );
        } catch (err) {
          submissionError =
            err instanceof Error ? err.message : "Wire-POST threw.";
        }
        if (submission && submission.submitted) {
          const detail = await lookupDetailForRunner(
            ctx,
            primarySource.jobId,
          );
          const gmailProbe = await validationProbe(ctx)({
            canonical,
            detail,
            applicant: ctx.config.applicant,
            resume,
          });
          const validation = {
            outcome:
              gmailProbe.outcome === "verified"
                ? ("verified" as const)
                : ("unverified" as const),
            reason:
              gmailProbe.outcome === "verified"
                ? gmailProbe.reason
                : "Submitted via wire-POST after browser failed; Gmail confirmation not yet observed.",
            channelsChecked: [
              "wire-level-submit" as const,
              ...gmailProbe.channelsChecked.filter(
                (c) => c !== "wire-level-submit",
              ),
            ],
            evidence: gmailProbe.evidence,
            at: new Date().toISOString(),
          };
          const wireStep: ApplicationProgressStep = {
            stage: "submitted",
            label: "Wire-POST submitted (fallback)",
            status: "passed",
            at: new Date().toISOString(),
            note:
              submission.reason ??
              "Wire-POST succeeded after the browser path failed.",
            detail: { kind: "action", actionId: "wire-post-submitted" },
          };
          ctx.attempts.update(claim.record.id, {
            status: "applied",
            packageState: submission.package.state,
            lastTransitionAuditId: submission.auditId,
            preparedAuditId: prepared.package.preparedAuditId,
            progressSteps: [...browserOutcome.steps, wireStep],
            validation,
            completed: true,
          });
          const refreshed = ctx.attempts.get(claim.record.id)!;
          return {
            record: refreshed,
            created: true,
            warnings: [...ruleOverrideWarnings, ...prepared.warnings],
            reason: validation.reason,
            timestamp: new Date().toISOString(),
          };
        }
        // Wire-POST did not submit (or threw). Continue to the
        // failure path below with a combined reason so the operator
        // sees both attempts.
        const wireReason =
          submissionError ??
          (submission ? submission.reason : null) ??
          "Wire-POST fallback did not submit.";
        const wireStep: ApplicationProgressStep = {
          stage: "failed",
          label: "Wire-POST fallback failed",
          status: "failed",
          at: new Date().toISOString(),
          note: wireReason,
          detail: { kind: "action", actionId: "wire-post-failed" },
        };
        const failReason = `${browserOutcome.reason} ${wireReason}`.trim();
        ctx.attempts.update(claim.record.id, {
          status: "failed",
          failureReason: failReason,
          progressSteps: [...browserOutcome.steps, wireStep],
          completed: true,
        });
        const refreshed = ctx.attempts.get(claim.record.id)!;
        return {
          record: refreshed,
          created: true,
          warnings: [...ruleOverrideWarnings, ...prepared.warnings],
          reason: failReason,
          timestamp: new Date().toISOString(),
        };
      }
      // Live mode is off — the wire-POST path is a no-op
      // (`submission-deferred`) and the browser already failed.
      // Mark the row as failed with the browser's reason; never
      // pretend the apply went through.
      const failReason =
        browserOutcome.reason ||
        "Apply failed before any submission could be made.";
      ctx.attempts.update(claim.record.id, {
        status: "failed",
        failureReason: failReason,
        progressSteps: browserOutcome.steps,
        completed: true,
      });
      const refreshed = ctx.attempts.get(claim.record.id)!;
      return {
        record: refreshed,
        created: true,
        warnings: [...ruleOverrideWarnings, ...prepared.warnings],
        reason: failReason,
        timestamp: new Date().toISOString(),
      };
    }

    // 5c. Browser was not attempted at all (no live mode + no port,
    //     or no allowlisted URL on the canonical row). The synthetic
    //     preview runner is only meaningful here — it documents
    //     "what would have been sent" for fixture/dev mode. In live
    //     mode without a browser port we still issue the real
    //     wire-POST first, and we only claim `applied` if that
    //     wire-POST actually submitted.
    const submission = await ctx.submitApplication(
      prepared.package.id,
      undefined,
    );
    const detail = await lookupDetailForRunner(ctx, primarySource.jobId);
    const runnerLiveSteps: ApplicationProgressStep[] = [];
    const persistRunnerStep = async (step: ApplicationProgressStep) => {
      runnerLiveSteps.push(step);
      try {
        ctx.attempts.update(claim.record.id, {
          status: "applying",
          progressSteps: [...runnerLiveSteps],
        });
      } catch {
        // The final record update below writes the complete runner
        // trail; a transient live-progress write failure must not
        // abort the apply.
      }
    };
    const runner = await runApplication(
      {
        canonical,
        detail,
        applicant: ctx.config.applicant,
        resume,
      },
      validationProbe(ctx),
      persistRunnerStep,
    );
    // In live mode, a wire-POST that did not submit is a real
    // failure — never claim `applied`. In fixture/preview mode
    // (`liveFetch=false`) the synthetic runner is honest about being
    // a preview ("Click submit: skipped — preview execution path")
    // and we keep the legacy `applied` mark so dev UX is preserved;
    // the validation outcome still drives the verdict.
    const wirePostFailedLive =
      ctx.config.jobs.liveFetch && !submission.submitted;
    const status =
      runner.validation.outcome === "failed" || wirePostFailedLive
        ? "failed"
        : "applied";
    ctx.attempts.update(claim.record.id, {
      status,
      packageState: submission.package.state,
      lastTransitionAuditId: submission.auditId,
      preparedAuditId: prepared.package.preparedAuditId,
      progressSteps: runner.steps,
      validation: runner.validation,
      failureReason:
        status === "failed"
          ? (submission.reason ?? runner.validation.reason)
          : undefined,
      completed: true,
    });
    const refreshed = ctx.attempts.get(claim.record.id)!;
    return {
      record: refreshed,
      created: true,
      warnings: [...ruleOverrideWarnings, ...prepared.warnings],
      reason: wirePostFailedLive
        ? (submission.reason ?? runner.validation.reason)
        : runner.validation.reason,
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    const reason =
      err instanceof Error ? err.message : "Apply failed.";
    ctx.attempts.update(claim.record.id, {
      status: "failed",
      failureReason: reason,
      progressSteps: failProgress(seededProgress, reason),
      completed: true,
    });
    const refreshed = ctx.attempts.get(claim.record.id)!;
    return {
      record: refreshed,
      created: true,
      warnings: [...ruleOverrideWarnings, ...prepared.warnings],
      reason,
      timestamp: new Date().toISOString(),
    };
  }
}

/**
 * Run the ADR-0018 browser-driver path if and only if:
 *   - `JOB_BOARDS_LIVE=true` (the global wire/browser gate),
 *   - a `browserApply` port is configured,
 *   - the canonical job carries a posting URL whose host is on the
 *     per-provider allowlist (the port enforces this too; we
 *     short-circuit early so we don't pay the Puppeteer warmup
 *     cost when we already know the URL is unusable).
 *
 * Returns the driver's outcome (which always carries the durable
 * step trail) or `null` when the driver was skipped. Progress
 * events stream into the DB on every tick so the frontend's 1.5s
 * poll surfaces a live execution log.
 */
export async function maybeRunBrowserApply(
  ctx: JobsContext,
  attemptId: string,
  canonical: CanonicalJob,
  resume: ApplicationDocumentRef | null,
) {
  if (!ctx.config.jobs.liveFetch) return null;
  if (!ctx.browserApply) return null;
  const source = canonical.sources[0];
  if (!source) return null;
  const postingUrl = source.applyUrl ?? source.url ?? canonical.primaryUrl;
  if (!postingUrl) return null;
  const applicant = ctx.config.applicant;
  const resumeBytes = await fetchResumeBytes(ctx, resume);
  const input: BrowserApplyInput = {
    provider: source.provider,
    postingUrl,
    parentActionId: attemptId,
    applicant: {
      firstName: applicant.firstName ?? "",
      lastName: applicant.lastName ?? "",
      email: applicant.email ?? "",
      phone: applicant.phone,
      location: applicant.location,
      linkedinUrl: applicant.linkedinUrl,
      portfolioUrl: applicant.portfolioUrl,
      githubUrl: applicant.githubUrl,
      salaryExpectation: applicant.salaryExpectation,
    },
    resume: resume
      ? {
          bytes: resumeBytes,
          filename: resume.name || "resume.pdf",
          mimeType: resume.mimeType || "application/pdf",
          webViewLink: resume.webViewLink ?? null,
        }
      : null,
  };
  // Persist on every step. The closure captures the durable attempt
  // id so the frontend's poll picks up each event as it lands.
  const liveSteps: ApplicationProgressStep[] = [];
  const persist = (step: ApplicationProgressStep) => {
    liveSteps.push(step);
    try {
      ctx.attempts.update(attemptId, {
        status: "applying",
        progressSteps: liveSteps,
      });
    } catch {
      // Persistence failures here are non-fatal — the driver still
      // returns the steps in its final result so the caller can
      // record them as a single batch.
    }
    // Mirror every meaningful step into the audit log. Steps
    // record only the safe display label + selector + URL host;
    // raw values never reach this path because the driver masked
    // them before emitting.
    ctx.audit.append({
      actor: "backend.services.jobs.applications.browser",
      actionClass: "jobs.application.apply",
      riskClass: "low",
      reversibility: "irreversible",
      target: `jobs:canonical:${canonical.id}`,
      outcome: step.status === "failed" ? "failure" : "partial",
      detail: {
        stage: step.stage,
        status: step.status,
        label: step.label,
        eventId:
          step.detail && step.detail.kind === "browser"
            ? step.detail.eventId
            : undefined,
        urlHost:
          step.detail && step.detail.kind === "browser"
            ? step.detail.urlHost
            : undefined,
        selector:
          step.detail && step.detail.kind === "browser"
            ? step.detail.selector
            : undefined,
      },
    });
  };
  try {
    return await ctx.browserApply.apply(
      input,
      persist,
      DEFAULT_BROWSER_APPLY_CONFIG,
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Driver threw.";
    const errorStep: ApplicationProgressStep = {
      stage: "failed",
      label: "Browser driver crashed",
      status: "failed",
      at: new Date().toISOString(),
      note: reason,
      detail: { kind: "browser", eventId: "driver-crash", urlHost: "unknown" },
    };
    persist(errorStep);
    return {
      outcome: "submit-failed" as const,
      finalStatus: null,
      reason,
      confirmationEvidence: null,
      steps: liveSteps,
    };
  }
}

/**
 * Short-circuit an existing record. Per ADR-0010 the apply flow is
 * one-click — there is no approval gate to wait on, so every
 * existing record is already in a terminal state from the operator's
 * perspective. This method just shapes the human-readable reason.
 */
export function shortCircuitExisting(existing: ApplicationRecord): {
  record: ApplicationRecord;
  reason: string;
} {
  const reason =
    existing.status === "applied"
      ? "Already applied."
      : existing.status === "failed"
        ? existing.statusReason ?? "Prior attempt failed."
        : existing.status === "needs_user_review"
          ? existing.statusReason ??
            "Application requires user review before resuming."
          : existing.statusReason ?? "Apply already in progress.";
  return { record: existing, reason };
}

export function claimNeedsReview(
  ctx: JobsContext,
  canonical: CanonicalJob,
  source: CanonicalJob["sources"][number],
  idempotencyKey: string,
  reason: string,
): { record: ApplicationRecord; created: boolean } {
  // Make a minimal placeholder package so the durable row carries
  // the same shape every other record does. dummyMode stays true.
  const profile = ctx.config.applicant;
  const pkg: ApplicationPackage = {
    id: `placeholder-${randomUUID()}`,
    jobId: source.jobId,
    provider: source.provider,
    jobSnapshot: {
      title: canonical.title,
      company: canonical.company,
      url: canonical.primaryUrl,
    },
    state: "prepared",
    preparedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    approvalId: null,
    preparedAuditId: "",
    lastTransitionAuditId: "",
    dummyMode: true,
    inputs: {
      jobId: source.jobId,
      contact: {
        firstName: profile.firstName,
        lastName: profile.lastName,
        email: profile.email,
        phone: profile.phone,
        location: profile.location,
        linkedinUrl: profile.linkedinUrl,
        portfolioUrl: profile.portfolioUrl,
        githubUrl: profile.githubUrl,
      },
      resume: null,
      coverLetter: null,
      workAuthorization: "decline-to-state",
      preferredLocation: null,
      customAnswers: [],
      source: "waz-apply",
      referral: null,
      eeo: null,
      consent: { reviewed: false, authorizesSubmission: false },
    },
    providerPreview: { shape: `${source.provider}:application`, summaryLines: [] },
  };
  const claim = ctx.attempts.claim({
    canonicalJobId: canonical.id,
    sourceProvider: source.provider,
    sourceExternalId: source.externalId,
    sourceJobId: source.jobId,
    package: pkg,
    idempotencyKey,
    resumeRef: null,
  });
  if (claim.created) {
    ctx.attempts.update(claim.record.id, {
      status: "needs_user_review",
      needsUserReviewReason: reason,
    });
  }
  const refreshed = ctx.attempts.get(claim.record.id)!;
  return { record: refreshed, created: claim.created };
}

/**
 * Resolve a `JobDetail` for the runner's plan. Returns `null` when
 * the provider's detail surface is unreachable — the runner falls
 * back to the canonical-job shape (no custom questions, generic
 * fields). This is best-effort: a missing detail does not block
 * the apply flow.
 */
export async function lookupDetailForRunner(
  ctx: JobsContext,
  jobId: string,
): Promise<JobDetail | null> {
  try {
    const res = await ctx.jobDetail(jobId);
    return res.job;
  } catch {
    return null;
  }
}
