import type {
  ApplicationProgressStep,
  ApplicationValidationEvidence,
  JobProviderId,
} from "@waz/contracts";

import {
  DEFAULT_BROWSER_APPLY_CONFIG,
  hostIsAllowed,
  maskForLog,
  type BlockerSignature,
  type BrowserApplyConfig,
  type BrowserApplyInput,
  type BrowserApplyPort,
  type BrowserApplyProgressCallback,
  type BrowserApplyResult,
} from "./browser-apply-port.js";
import type {
  CaptchaSolverService,
  CaptchaChallenge,
} from "../captcha/solver.js";
import {
  buildDetectedFieldPlans,
  CONFIRMATION_SIGNATURES,
  detectConfirmation,
  discoverForm,
  discoverFormFields,
  fillDetectedField,
  findFileInputSelector,
  findSubmitSelector,
  formReadiness,
  type DetectedFieldPlan,
} from "./_browser-form-discovery.js";
import {
  detectBlocker,
  extractSitekey,
  injectChallengeToken,
  mapSelectorToChallengeType,
} from "./_browser-captcha.js";
import type {
  PuppeteerBrowser,
  PuppeteerLike,
  PuppeteerPage,
} from "./_browser-puppeteer-types.js";

export { detectBlocker } from "./_browser-captcha.js";

/**
 * Puppeteer-backed implementation of `BrowserApplyPort` (ADR-0018).
 *
 * The actual `puppeteer` import is lazy: the dep is `optionalDependencies`
 * in package.json so an environment without Chromium just falls back
 * to the wire-POST path. When Puppeteer IS installed, this driver
 * navigates to the canonical posting URL, scans the form, fills every
 * field whose `name` or `id` matches a known synonym, attaches the
 * resume, scans for CAPTCHA / login / MFA blockers BEFORE clicking
 * submit, then clicks and looks for a confirmation page.
 *
 * Every step the driver takes is emitted via `onProgress` AS it
 * happens. The caller (`JobsService.applyCanonical`) persists each
 * tick onto the durable `ApplicationRecord.progressSteps` row so the
 * frontend's 1.5s poll sees live progress, not an end-of-flight dump.
 */

export class PuppeteerBrowserApplyDriver implements BrowserApplyPort {
  private puppeteerMod: PuppeteerLike | null = null;
  private browser: PuppeteerBrowser | null = null;
  /**
   * Optional CAPTCHA solver (ADR-0019 Band A). When supplied AND live,
   * a detected CAPTCHA is routed through the solver before falling
   * back to `needs_user_action`. When null or not live, the driver
   * keeps its pre-ADR-0019 short-circuit behavior verbatim.
   */
  private readonly captchaSolver: CaptchaSolverService | null;

  constructor(captchaSolver: CaptchaSolverService | null = null) {
    this.captchaSolver = captchaSolver;
  }

  /**
   * Try to load Puppeteer. Returns null when the optional dependency
   * is not installed. The caller can then short-circuit to the
   * wire-POST fallback without ever throwing.
   */
  private async loadPuppeteer(): Promise<PuppeteerLike | null> {
    if (this.puppeteerMod) return this.puppeteerMod;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await (Function(
        'return import("puppeteer")',
      ) as () => Promise<unknown>)();
      // Both ESM default and CJS shapes are handled.
      const candidate = (mod?.default ?? mod) as PuppeteerLike;
      if (typeof candidate?.launch !== "function") return null;
      this.puppeteerMod = candidate;
      return candidate;
    } catch {
      return null;
    }
  }

  async apply(
    input: BrowserApplyInput,
    onProgress: BrowserApplyProgressCallback,
    cfg: BrowserApplyConfig = DEFAULT_BROWSER_APPLY_CONFIG,
  ): Promise<BrowserApplyResult> {
    const emitted: ApplicationProgressStep[] = [];
    const emit = async (step: ApplicationProgressStep): Promise<void> => {
      emitted.push(step);
      await onProgress(step);
    };
    const allow = hostIsAllowed(input.provider, input.postingUrl);
    if (!allow.ok) {
      const step: ApplicationProgressStep = {
        stage: "failed",
        label: `Refusing to navigate (host not allowlisted: ${allow.host ?? "unknown"})`,
        status: "failed",
        at: new Date().toISOString(),
        note:
          `Per ADR-0018 §"Safety invariants", the driver only navigates ` +
          `to the per-provider allowlist. Host "${allow.host ?? "unknown"}" ` +
          `is outside the allowlist for "${input.provider}".`,
        detail: {
          kind: "browser",
          eventId: "host-rejected",
          urlHost: allow.host ?? "unknown",
        },
      };
      await emit(step);
      return {
        outcome: "disallowed-host",
        finalStatus: null,
        reason: step.note ?? "host not allowlisted",
        confirmationEvidence: null,
        steps: emitted,
      };
    }

    const puppeteer = await this.loadPuppeteer();
    if (!puppeteer) {
      const step: ApplicationProgressStep = {
        stage: "preparing",
        label: "Browser driver unavailable",
        status: "skipped",
        at: new Date().toISOString(),
        note:
          "Puppeteer is not installed in this environment; falling back " +
          "to the wire-POST path (ADR-0017).",
        detail: {
          kind: "browser",
          eventId: "driver-unavailable",
          urlHost: allow.host!,
        },
      };
      await emit(step);
      return {
        outcome: "driver-unavailable",
        finalStatus: null,
        reason: step.note!,
        confirmationEvidence: null,
        steps: emitted,
      };
    }

    const deadline = Date.now() + cfg.totalTimeoutMs;
    const remaining = () => Math.max(0, deadline - Date.now());

    let page: PuppeteerPage | null = null;
    try {
      if (!this.browser) {
        // Honour `PUPPETEER_EXECUTABLE_PATH` so the Dockerfile (which
        // installs Chromium via apk and skips Puppeteer's bundled
        // download) can wire the same image-shipped binary in.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const launchOpts: any = {
          headless: cfg.headless ? "new" : false,
          args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
        };
        const exe = process.env.PUPPETEER_EXECUTABLE_PATH;
        if (exe) launchOpts.executablePath = exe;
        this.browser = await puppeteer.launch(launchOpts);
      }
      page = await this.browser.newPage();
      page.setDefaultTimeout(cfg.actionTimeoutMs);

      // 1. Navigate to the apply URL.
      await emit({
        stage: "navigating",
        label: `Navigating to ${allow.host}`,
        status: "active",
        at: new Date().toISOString(),
        detail: { kind: "browser", eventId: "navigate-start", urlHost: allow.host! },
      });
      let httpStatus: number | null = null;
      try {
        const res = await page.goto(input.postingUrl, {
          timeout: Math.min(cfg.actionTimeoutMs, remaining()),
          waitUntil: "domcontentloaded",
        });
        httpStatus = res?.status() ?? null;
      } catch (err) {
        const reason = err instanceof Error ? err.message : "Navigation failed.";
        await emit({
          stage: "failed",
          label: "Navigation failed",
          status: "failed",
          at: new Date().toISOString(),
          note: reason,
          detail: { kind: "browser", eventId: "navigate-failed", urlHost: allow.host! },
        });
        return {
          outcome: "submit-failed",
          finalStatus: httpStatus,
          reason,
          confirmationEvidence: null,
          steps: emitted,
        };
      }
      await emit({
        stage: "navigating",
        label: `Page loaded (HTTP ${httpStatus ?? "?"})`,
        status: "passed",
        at: new Date().toISOString(),
        detail: { kind: "browser", eventId: "page-loaded", urlHost: allow.host! },
      });

      if (remaining() === 0) {
        return timeoutResult(emitted, allow.host!);
      }

      // 2. Early auth scan. CAPTCHA widgets are often present on the
      // page before they are executed, so we defer CAPTCHA handling
      // until after form discovery/fill and just block login/MFA here.
      const blocker = await detectBlocker(page, "auth");
      if (blocker) {
        const resolved = await this.tryResolveCaptcha(
          page,
          blocker,
          input,
          allow.host!,
          emit,
        );
        if (!resolved.solved) {
          await emit({
            stage:
              blocker.kind === "captcha" ? "captcha_blocked" : "auth_blocked",
            label: blocker.description,
            status: "requires_user_input",
            at: new Date().toISOString(),
            note:
              `Detected by selector \`${blocker.selector}\`. The apply has ` +
              `been paused; resolve the challenge in a real browser, then ` +
              `re-click Apply.`,
            detail: {
              kind: "browser",
              eventId:
                blocker.kind === "captcha" ? "captcha-detected" : "auth-detected",
              urlHost: allow.host!,
              selector: blocker.selector,
            },
          });
          return {
            outcome:
              blocker.kind === "captcha" ? "captcha_blocked" : "auth_blocked",
            finalStatus: httpStatus,
            reason: blocker.description,
            confirmationEvidence: null,
            steps: emitted,
          };
        }
      }

      // 3. Discover the form.
      const formInfo = await discoverForm(page);
      if (!formInfo) {
        await emit({
          stage: "failed",
          label: "Form not detected",
          status: "failed",
          at: new Date().toISOString(),
          note:
            "Could not find an application form on the page. " +
            "Falling back to wire-POST (ADR-0017).",
          detail: { kind: "browser", eventId: "form-not-detected", urlHost: allow.host! },
        });
        return {
          outcome: "form-not-detected",
          finalStatus: httpStatus,
          reason: "Form not detected.",
          confirmationEvidence: null,
          steps: emitted,
        };
      }
      await emit({
        stage: "filling_form",
        label: `Form detected: ${formInfo.fieldCount} fields, ${formInfo.fileInputCount} attachment(s)`,
        status: "active",
        at: new Date().toISOString(),
        note: formInfo.formSelector
          ? `Form selector: ${formInfo.formSelector}.`
          : undefined,
        detail: { kind: "browser", eventId: "form-detected", urlHost: allow.host! },
      });

      // 4. Inspect the actual page fields, then fill/log only fields
      // that exist on this form. A second pass catches fields that
      // appear after a dropdown/radio choice triggers validation logic.
      const handledFieldKeys = new Set<string>();
      const manualReviewPlans: DetectedFieldPlan[] = [];
      for (let pass = 0; pass < 2; pass += 1) {
        if (remaining() === 0) return timeoutResult(emitted, allow.host!);
        const fields = await discoverFormFields(page);
        const plans = buildDetectedFieldPlans(fields, input.applicant);
        const readiness = formReadiness(plans);
        await emit({
          stage: "filling_form",
          label:
            pass === 0
              ? `Detected ${readiness.requiredCount} required and ${readiness.optionalCount} optional field(s)`
              : `Dynamic field check: ${readiness.requiredCount} required and ${readiness.optionalCount} optional field(s)`,
          status: "passed",
          at: new Date().toISOString(),
          note:
            `${readiness.unsupportedCount} optional unsupported; ` +
            `${readiness.manualReviewCount} requiring manual review.`,
          detail: {
            kind: "browser",
            eventId: pass === 0 ? "fields-detected" : "dynamic-fields-detected",
            urlHost: allow.host!,
          },
        });

        let filledThisPass = 0;
        for (const plan of plans) {
          const fieldKey = `${plan.field.selector}:${plan.field.normalizedLabel}`;
          if (handledFieldKeys.has(fieldKey)) continue;
          if (plan.status === "upload") continue;
          handledFieldKeys.add(fieldKey);

          if (plan.status === "skip-optional" || plan.status === "unsupported") {
            await emit({
              stage: "filling_form",
              label: `${plan.field.label}: skipped`,
              status: "skipped",
              at: new Date().toISOString(),
              note: plan.reason,
              detail: {
                kind: "field",
                fieldId: plan.field.fieldId,
                fieldLabel: plan.field.label,
                displayValue: "(skipped)",
                redacted: false,
              },
            });
            continue;
          }

          if (plan.status === "manual-review" || !plan.value) {
            manualReviewPlans.push(plan);
            await emit({
              stage: "filling_form",
              label: `${plan.field.label}: manual review required`,
              status: "requires_user_input",
              at: new Date().toISOString(),
              note: plan.reason,
              detail: {
                kind: "field",
                fieldId: plan.field.fieldId,
                fieldLabel: plan.field.label,
                displayValue: "(needs review)",
                redacted: false,
              },
            });
            continue;
          }

          try {
            await delayForInteraction(cfg);
            const ok = await fillDetectedField(
              page,
              plan.field,
              plan.value,
              randomInteractionDelay(cfg),
            );
            if (!ok) {
              throw new Error("No matching page control option was available.");
            }
          } catch (err) {
            manualReviewPlans.push(plan);
            await emit({
              stage: "filling_form",
              label: `${plan.field.label}: fill failed`,
              status: "requires_user_input",
              at: new Date().toISOString(),
              note: err instanceof Error ? err.message : "field fill threw",
              detail: {
                kind: "field",
                fieldId: plan.field.fieldId,
                fieldLabel: plan.field.label,
                displayValue: "(fill failed)",
                redacted: false,
              },
            });
            continue;
          }

          filledThisPass += 1;
          const display =
            plan.redaction === "none"
              ? plan.value
              : maskForLog(plan.value, plan.redaction);
          await emit({
            stage: "filling_form",
            label: `${plan.field.label}: ${display}`,
            status: "passed",
            at: new Date().toISOString(),
            note: plan.field.required ? "Required field filled." : "Optional field filled.",
            detail: {
              kind: "field",
              fieldId: plan.field.fieldId,
              fieldLabel: plan.field.label,
              displayValue: display,
              redacted: plan.redaction !== "none",
            },
          });
        }
        if (filledThisPass === 0) break;
        await delayForInteraction(cfg);
      }

      // 5. Upload resume when the actual page exposes a file input.
      if (input.resume) {
        const fileSelector = await findFileInputSelector(page);
        if (!fileSelector) {
          await emit({
            stage: "uploading_documents",
            label: "Resume: no file input on page",
            status: "skipped",
            at: new Date().toISOString(),
            note:
              "Page has no resume file input; provider may accept a URL " +
              "field instead. Falling back to the wire-POST path will " +
              "include the Drive link.",
            detail: { kind: "browser", eventId: "no-file-input", urlHost: allow.host! },
          });
        } else if (!input.resume.bytes) {
          await emit({
            stage: "uploading_documents",
            label: "Resume: no bytes available",
            status: "requires_user_input",
            at: new Date().toISOString(),
            note:
              "Drive content fetch returned no bytes. Connect Drive with " +
              "the content scope or upload a local resume.",
            detail: { kind: "browser", eventId: "resume-bytes-missing", urlHost: allow.host! },
          });
        } else {
          try {
            const handle = await page.$(fileSelector);
            if (handle?.uploadFile) {
              // Write the bytes to a temp file Puppeteer can read.
              const path = await writeTempResume(
                input.resume.bytes,
                input.resume.filename,
              );
              await handle.uploadFile(path);
              await emit({
                stage: "uploading_documents",
                label: `Attached resume: ${input.resume.filename}`,
                status: "passed",
                at: new Date().toISOString(),
                detail: { kind: "browser", eventId: "resume-uploaded", urlHost: allow.host! },
              });
            }
          } catch (err) {
            await emit({
              stage: "uploading_documents",
              label: "Resume upload failed",
              status: "failed",
              at: new Date().toISOString(),
              note: err instanceof Error ? err.message : "uploadFile() threw",
              detail: { kind: "browser", eventId: "resume-upload-failed", urlHost: allow.host! },
            });
          }
        }
      } else {
        await emit({
          stage: "uploading_documents",
          label: "Resume: not configured",
          status: "skipped",
          at: new Date().toISOString(),
          note: "No resume reference resolved upstream.",
          detail: { kind: "browser", eventId: "resume-missing", urlHost: allow.host! },
        });
      }

      const finalFields = await discoverFormFields(page);
      const finalPlans = buildDetectedFieldPlans(finalFields, input.applicant);
      const finalReadiness = formReadiness(finalPlans);
      const uploadManualPlans = finalPlans.filter(
        (p) =>
          p.status === "upload" &&
          p.field.required &&
          (!input.resume || !input.resume.bytes),
      );
      const finalManual = [
        ...manualReviewPlans,
        ...finalPlans.filter((p) => p.status === "manual-review"),
        ...uploadManualPlans,
      ];
      const manualLabels = Array.from(
        new Set(finalManual.map((p) => p.field.label)),
      );
      if (!finalReadiness.ready || manualLabels.length > 0) {
        const reason =
          manualLabels.length > 0
            ? `Manual review required for: ${manualLabels.join(", ")}.`
            : "Required fields remain unresolved.";
        await emit({
          stage: "needs_review",
          label: "Form is not ready to submit",
          status: "requires_user_input",
          at: new Date().toISOString(),
          note: reason,
          detail: { kind: "browser", eventId: "submission-not-ready", urlHost: allow.host! },
        });
        return {
          outcome: "manual-review-required",
          finalStatus: httpStatus,
          reason,
          confirmationEvidence: null,
          steps: emitted,
        };
      }
      await emit({
        stage: "filling_form",
        label: "Form ready to submit",
        status: "passed",
        at: new Date().toISOString(),
        note: "All detected required fields were filled or handled.",
        detail: { kind: "browser", eventId: "submission-ready", urlHost: allow.host! },
      });

      // 6. Final pre-submit blocker scan (covers dynamically-rendered widgets).
      const lateBlocker = await detectBlocker(page);
      if (lateBlocker) {
        const lateResolved = await this.tryResolveCaptcha(
          page,
          lateBlocker,
          input,
          allow.host!,
          emit,
        );
        if (!lateResolved.solved) {
          await emit({
            stage:
              lateBlocker.kind === "captcha"
                ? "captcha_blocked"
                : "auth_blocked",
            label: lateBlocker.description,
            status: "requires_user_input",
            at: new Date().toISOString(),
            note:
              `Detected after form fill, before submit, by selector ` +
              `\`${lateBlocker.selector}\`.`,
            detail: {
              kind: "browser",
              eventId:
                lateBlocker.kind === "captcha"
                  ? "captcha-detected"
                  : "auth-detected",
              urlHost: allow.host!,
              selector: lateBlocker.selector,
            },
          });
          return {
            outcome:
              lateBlocker.kind === "captcha" ? "captcha_blocked" : "auth_blocked",
            finalStatus: httpStatus,
            reason: lateBlocker.description,
            confirmationEvidence: null,
            steps: emitted,
          };
        }
      }

      // 7. Click submit.
      const submitSelector = await findSubmitSelector(page);
      if (!submitSelector) {
        await emit({
          stage: "failed",
          label: "Submit control not found",
          status: "failed",
          at: new Date().toISOString(),
          detail: { kind: "browser", eventId: "submit-not-found", urlHost: allow.host! },
        });
        return {
          outcome: "submit-failed",
          finalStatus: httpStatus,
          reason: "Submit control not found.",
          confirmationEvidence: null,
          steps: emitted,
        };
      }
      await emit({
        stage: "submitting",
        label: "Clicking submit",
        status: "active",
        at: new Date().toISOString(),
        detail: { kind: "browser", eventId: "submit-click", urlHost: allow.host! },
      });
      try {
        await page.click(submitSelector);
      } catch (err) {
        const reason = err instanceof Error ? err.message : "click() threw";
        await emit({
          stage: "failed",
          label: "Submit click failed",
          status: "failed",
          at: new Date().toISOString(),
          note: reason,
          detail: { kind: "browser", eventId: "submit-click-failed", urlHost: allow.host! },
        });
        return {
          outcome: "submit-failed",
          finalStatus: httpStatus,
          reason,
          confirmationEvidence: null,
          steps: emitted,
        };
      }

      // 8. Look for a confirmation page.
      const confirmation = await detectConfirmation(page, remaining());
      if (confirmation) {
        const evidence: ApplicationValidationEvidence = {
          channel: "confirmation-page",
          headline: confirmation.headline,
          observedAt: new Date().toISOString(),
          externalId: null,
        };
        await emit({
          stage: "submitted",
          label: confirmation.headline,
          status: "passed",
          at: new Date().toISOString(),
          detail: { kind: "browser", eventId: "confirmation-page", urlHost: allow.host! },
        });
        return {
          outcome: "submitted",
          finalStatus: httpStatus,
          reason: confirmation.headline,
          confirmationEvidence: evidence,
          steps: emitted,
        };
      }

      await emit({
        stage: "submitted",
        label: "Submit clicked; no confirmation page detected",
        status: "uncertain",
        at: new Date().toISOString(),
        note:
          "The driver clicked submit but did not see a confirmation page. " +
          "Gmail confirmation search runs next.",
        detail: { kind: "browser", eventId: "submitted-unverified", urlHost: allow.host! },
      });
      return {
        outcome: "submitted",
        finalStatus: httpStatus,
        reason: "Submitted; no confirmation page seen.",
        confirmationEvidence: null,
        steps: emitted,
      };
    } finally {
      if (page) {
        try {
          await page.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  /**
   * Try to resolve a detected CAPTCHA via the ADR-0019 solver.
   * Returns `{ solved: true }` only when the solver returned a token
   * AND the token was successfully injected into the page; in every
   * other case (auth-kind blocker, solver not configured, sitekey not
   * extracted, solver refused / timed out / errored, injection
   * failed) returns `{ solved: false }` and the caller falls through
   * to the existing short-circuit. Emits one progress step per
   * outcome — success or failure — for the live execution log.
   */
  private async tryResolveCaptcha(
    page: PuppeteerPage,
    blocker: BlockerSignature,
    input: BrowserApplyInput,
    surfaceHost: string,
    emit: (step: ApplicationProgressStep) => Promise<void>,
  ): Promise<{ solved: boolean }> {
    if (blocker.kind !== "captcha") return { solved: false };
    if (!this.captchaSolver || !this.captchaSolver.isLive()) {
      return { solved: false };
    }
    const challengeType = mapSelectorToChallengeType(blocker.selector);
    if (challengeType === null) return { solved: false };

    const extracted = await extractSitekey(page, challengeType);
    if (!extracted) return { solved: false };

    const pageUrl = page.url();
    const challenge: CaptchaChallenge = {
      type: challengeType,
      sitekey: extracted,
      pageUrl,
      surfaceHost,
      challengeInstanceId: `${challengeType}:${extracted}`,
    };

    await emit({
      stage: "captcha_blocked",
      label: `CAPTCHA detected — invoking solver (${challengeType})`,
      status: "active",
      at: new Date().toISOString(),
      detail: {
        kind: "browser",
        eventId: "captcha-solver-invoked",
        urlHost: surfaceHost,
        selector: blocker.selector,
      },
    });

    const result = await this.captchaSolver.solve({
      parentActionClass: "jobs.application.apply",
      parentActionId: input.parentActionId,
      challenge,
    });

    if (result.outcome !== "solved" || !result.responseToken) {
      await emit({
        stage: "captcha_blocked",
        label: `Solver outcome: ${result.outcome}${
          result.errorClass ? ` (${result.errorClass})` : ""
        }`,
        status: "requires_user_input",
        at: new Date().toISOString(),
        note:
          `Solver did not produce a usable token; falling back to ` +
          `manual resolution.`,
        detail: {
          kind: "browser",
          eventId: "captcha-solver-failed",
          urlHost: surfaceHost,
          selector: blocker.selector,
        },
      });
      return { solved: false };
    }

    const injected = await injectChallengeToken(
      page,
      challengeType,
      result.responseToken,
    );
    if (!injected) {
      await emit({
        stage: "captcha_blocked",
        label: "Solver returned a token but injection failed",
        status: "requires_user_input",
        at: new Date().toISOString(),
        note:
          `Could not write the response token into the challenge form; ` +
          `falling back to manual resolution.`,
        detail: {
          kind: "browser",
          eventId: "captcha-injection-failed",
          urlHost: surfaceHost,
          selector: blocker.selector,
        },
      });
      return { solved: false };
    }

    await emit({
      stage: "filling_form",
      label: `CAPTCHA solved (${challengeType}) in ${result.latencyMs}ms`,
      status: "passed",
      at: new Date().toISOString(),
      note:
        `Token injected via ADR-0019 solver (provider: 2captcha). ` +
        `Continuing apply.`,
      detail: {
        kind: "browser",
        eventId: "captcha-solved",
        urlHost: surfaceHost,
        selector: blocker.selector,
      },
    });
    return { solved: true };
  }

  async shutdown(): Promise<void> {
    if (this.browser) {
      try {
        await this.browser.close();
      } catch {
        /* ignore */
      }
      this.browser = null;
    }
  }
}

function timeoutResult(
  emitted: ApplicationProgressStep[],
  host: string,
): BrowserApplyResult {
  emitted.push({
    stage: "failed",
    label: "Apply timeout (90s)",
    status: "failed",
    at: new Date().toISOString(),
    note: "Hard per-apply timeout from ADR-0018 elapsed.",
    detail: { kind: "browser", eventId: "timeout", urlHost: host },
  });
  return {
    outcome: "timeout",
    finalStatus: null,
    reason: "Apply timeout.",
    confirmationEvidence: null,
    steps: emitted,
  };
}

function randomInteractionDelay(cfg: BrowserApplyConfig): number {
  const min = Math.max(0, cfg.interactionDelayMs.min);
  const max = Math.max(min, cfg.interactionDelayMs.max);
  return Math.floor(min + Math.random() * (max - min + 1));
}

async function delayForInteraction(cfg: BrowserApplyConfig): Promise<void> {
  const ms = randomInteractionDelay(cfg);
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Spool the resume bytes to a tmpdir path so Puppeteer's `uploadFile`
 * can pick them up. The file is unlinked on shutdown via the OS
 * tmpdir cleanup; we do not delete it here because Puppeteer needs
 * it to live past the synchronous call.
 */
async function writeTempResume(
  bytes: Uint8Array,
  filename: string,
): Promise<string> {
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeFile } = await import("node:fs/promises");
  const safe = filename.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const path = join(tmpdir(), `waz-resume-${Date.now()}-${safe}`);
  await writeFile(path, bytes, { mode: 0o600 });
  return path;
}

export const TEST_ONLY = {
  buildDetectedFieldPlans,
  discoverFormFields,
  fillDetectedField,
  formReadiness,
  CONFIRMATION_SIGNATURES,
};
