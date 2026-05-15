import type {
  ApplicationProgressStep,
  ApplicationValidationEvidence,
  JobProviderId,
} from "@waz/contracts";

import {
  BLOCKER_SIGNATURES,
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
import type { ChallengeType } from "../captcha/types.js";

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

/**
 * Field-name synonyms the driver matches when filling. Each entry
 * lists the candidate `name`/`id` patterns plus the operator-facing
 * label and a mask kind. The match is `(name|id|placeholder).includes(synonym)`,
 * lower-cased. Conservative on purpose: a field the driver cannot
 * identify is recorded as "unknown field skipped" rather than guessed.
 */
interface FieldSpec {
  fieldId: string;
  fieldLabel: string;
  synonyms: ReadonlyArray<string>;
  value: string | null;
  redact: "email" | "phone" | "text" | "none";
}

interface ConfirmationSignature {
  /** Substring matched (case-insensitive) against the page body text. */
  bodyText: string;
  /** Short headline the validator records as evidence. */
  headline: string;
}

/**
 * Confirmation-page heuristics. Conservative — false-positives here
 * cause the row to claim `submitted` when it isn't, which is worse
 * than a false-negative (`unverified`).
 */
const CONFIRMATION_SIGNATURES: ReadonlyArray<ConfirmationSignature> = [
  { bodyText: "thanks for applying", headline: "Confirmation page: \"Thanks for applying\"." },
  { bodyText: "application received", headline: "Confirmation page: \"Application received\"." },
  { bodyText: "we have received your application", headline: "Confirmation page: \"We have received your application\"." },
  { bodyText: "your application has been submitted", headline: "Confirmation page: \"Your application has been submitted\"." },
  { bodyText: "thank you for your interest", headline: "Confirmation page: \"Thank you for your interest\"." },
];

interface PuppeteerLike {
  launch(opts: unknown): Promise<PuppeteerBrowser>;
}

interface PuppeteerBrowser {
  newPage(): Promise<PuppeteerPage>;
  close(): Promise<void>;
}

interface PuppeteerPage {
  goto(url: string, opts?: { timeout?: number; waitUntil?: string }): Promise<{ status(): number } | null>;
  url(): string;
  $(selector: string): Promise<PuppeteerHandle | null>;
  $$(selector: string): Promise<PuppeteerHandle[]>;
  // The signature is intentionally loose — `evaluate` runs the callback
  // in the browser context where DOM types live; the Node typechecker
  // should not try to type the body.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  evaluate(fn: any, ...args: any[]): Promise<any>;
  type(selector: string, value: string, opts?: { delay?: number }): Promise<void>;
  click(selector: string, opts?: { delay?: number }): Promise<void>;
  setDefaultTimeout(ms: number): void;
  waitForSelector(selector: string, opts?: { timeout?: number; visible?: boolean }): Promise<PuppeteerHandle | null>;
  content(): Promise<string>;
  close(): Promise<void>;
}

interface PuppeteerHandle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  evaluate(fn: any): Promise<any>;
  uploadFile?(...paths: string[]): Promise<void>;
}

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

      // 2. Pre-submit CAPTCHA / auth scan.
      const blocker = await detectBlocker(page);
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

      // 4. Fill every recognised text field.
      const fieldSpecs = buildFieldSpecs(input.applicant);
      for (const spec of fieldSpecs) {
        if (remaining() === 0) return timeoutResult(emitted, allow.host!);
        if (!spec.value) {
          await emit({
            stage: "filling_form",
            label: `${spec.fieldLabel}: (not configured)`,
            status: "skipped",
            at: new Date().toISOString(),
            detail: {
              kind: "field",
              fieldId: spec.fieldId,
              fieldLabel: spec.fieldLabel,
              displayValue: "(not configured)",
              redacted: false,
            },
          });
          continue;
        }
        const selector = await findFieldSelector(page, spec.synonyms);
        if (!selector) {
          await emit({
            stage: "filling_form",
            label: `${spec.fieldLabel}: (field not found on page)`,
            status: "skipped",
            at: new Date().toISOString(),
            detail: {
              kind: "field",
              fieldId: spec.fieldId,
              fieldLabel: spec.fieldLabel,
              displayValue: "(not on page)",
              redacted: false,
            },
          });
          continue;
        }
        try {
          await page.type(selector, spec.value, { delay: 5 });
        } catch (err) {
          await emit({
            stage: "filling_form",
            label: `${spec.fieldLabel}: type failed`,
            status: "failed",
            at: new Date().toISOString(),
            note: err instanceof Error ? err.message : "type() threw",
            detail: {
              kind: "field",
              fieldId: spec.fieldId,
              fieldLabel: spec.fieldLabel,
              displayValue: "(type failed)",
              redacted: false,
            },
          });
          continue;
        }
        const display =
          spec.redact === "none"
            ? spec.value
            : maskForLog(spec.value, spec.redact);
        await emit({
          stage: "filling_form",
          label: `${spec.fieldLabel}: ${display}`,
          status: "passed",
          at: new Date().toISOString(),
          detail: {
            kind: "field",
            fieldId: spec.fieldId,
            fieldLabel: spec.fieldLabel,
            displayValue: display,
            redacted: spec.redact !== "none",
          },
        });
      }

      // 5. Upload resume.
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

/**
 * Map a `BlockerSignature.selector` to a `ChallengeType` for the
 * solver. Returns null when the selector isn't solver-eligible (auth
 * blockers, or CAPTCHA shapes the local code hasn't authorized).
 */
function mapSelectorToChallengeType(
  selector: string,
): ChallengeType | null {
  if (selector.includes("recaptcha")) return "recaptcha-v2";
  if (selector.includes("hcaptcha") || selector.includes("h-captcha")) {
    return "hcaptcha";
  }
  if (
    selector.includes("turnstile") ||
    selector.includes("challenges.cloudflare.com")
  ) {
    return "turnstile";
  }
  return null;
}

/**
 * Extract the challenge sitekey from the DOM. Looks first for the
 * standard `data-sitekey` attribute (the typical reCAPTCHA / hCaptcha
 * / Turnstile widget shape), then falls back to the iframe `src` URL
 * params (`?k=` for reCAPTCHA, `?sitekey=` for hCaptcha and
 * Turnstile). Returns null when nothing usable was found; the caller
 * treats null as "can't solve" and falls back to manual resolution.
 */
async function extractSitekey(
  page: PuppeteerPage,
  type: ChallengeType,
): Promise<string | null> {
  try {
    return await page.evaluate(`(() => {
      var TYPE = ${JSON.stringify(type)};
      var widgetSelector =
        TYPE === "hcaptcha" ? ".h-captcha[data-sitekey]"
        : TYPE === "turnstile" ? ".cf-turnstile[data-sitekey], [data-sitekey][data-callback*='turnstile' i]"
        : ".g-recaptcha[data-sitekey], [data-sitekey]";
      var widget = document.querySelector(widgetSelector);
      if (widget) {
        var k = widget.getAttribute("data-sitekey");
        if (k && k.length > 0) return k;
      }
      var iframeSelector =
        TYPE === "hcaptcha" ? 'iframe[src*="hcaptcha"]'
        : TYPE === "turnstile" ? 'iframe[src*="turnstile"], iframe[src*="challenges.cloudflare.com"]'
        : 'iframe[src*="recaptcha"]';
      var iframe = document.querySelector(iframeSelector);
      if (iframe) {
        try {
          var u = new URL(iframe.getAttribute("src") || "", window.location.origin);
          var param = (TYPE === "recaptcha-v2" || TYPE === "recaptcha-v3") ? "k" : "sitekey";
          var v = u.searchParams.get(param);
          if (v && v.length > 0) return v;
        } catch (e) { /* ignore */ }
      }
      return null;
    })()`);
  } catch {
    return null;
  }
}

/**
 * Inject the solver's response token into the challenge form's
 * expected hidden input. Returns true on success. The selectors used
 * here are the documented "where the solved token goes" pattern from
 * each provider's official integration docs.
 */
async function injectChallengeToken(
  page: PuppeteerPage,
  type: ChallengeType,
  token: string,
): Promise<boolean> {
  try {
    return await page.evaluate(`(() => {
      var TYPE = ${JSON.stringify(type)};
      var TOKEN = ${JSON.stringify(token)};
      function setValue(el, value) {
        if (!el) return false;
        // Only write to elements that natively expose .value (the
        // documented CAPTCHA-framework hidden inputs / textareas).
        // Refuse non-form elements rather than fall back to
        // innerHTML, which would be an XSS vector if a future
        // selector matched a generic element.
        if (!("value" in el)) return false;
        try {
          el.value = value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        } catch (e) { return false; }
      }
      var selectors =
        TYPE === "hcaptcha" ? ['[name="h-captcha-response"]', '[name="g-recaptcha-response"]']
        : TYPE === "turnstile" ? ['[name="cf-turnstile-response"]']
        : ['#g-recaptcha-response', '[name="g-recaptcha-response"]'];
      var ok = false;
      for (var i = 0; i < selectors.length; i++) {
        var matches = document.querySelectorAll(selectors[i]);
        for (var j = 0; j < matches.length; j++) {
          if (setValue(matches[j], TOKEN)) ok = true;
        }
      }
      return ok;
    })()`);
  } catch {
    return false;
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

/**
 * Scan the page for any known CAPTCHA / login / MFA widget. Returns
 * the first signature that matched, or null when the page is clean.
 */
export async function detectBlocker(
  page: PuppeteerPage,
): Promise<BlockerSignature | null> {
  for (const sig of BLOCKER_SIGNATURES) {
    try {
      const handle = await page.$(sig.selector);
      if (handle) return sig;
    } catch {
      /* selector engine errors fall through */
    }
  }
  return null;
}

/**
 * Walk the DOM for the application form. Returns a small description
 * including the form selector and the number of fields / file inputs
 * the driver will be working with. Null when no form is detected.
 */
async function discoverForm(page: PuppeteerPage): Promise<{
  formSelector: string | null;
  fieldCount: number;
  fileInputCount: number;
} | null> {
  // Body runs in the browser context where DOM globals exist; the Node
  // typechecker cannot type-check it. The function is serialised to a
  // string by Puppeteer before execution.
  return page.evaluate(`(() => {
    const candidates = Array.from(document.querySelectorAll("form"));
    let target = null;
    let bestScore = 0;
    for (const f of candidates) {
      const inputs = f.querySelectorAll(
        'input:not([type="hidden"]), textarea, select',
      );
      const score = inputs.length;
      if (score > bestScore) {
        bestScore = score;
        target = f;
      }
    }
    if (!target) return null;
    const fieldCount = target.querySelectorAll(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select',
    ).length;
    const fileInputCount =
      target.querySelectorAll('input[type="file"]').length;
    let selector = "form";
    if (target.id) selector = "form#" + target.id;
    else if (target.getAttribute("name")) selector = 'form[name="' + target.getAttribute("name") + '"]';
    return { formSelector: selector, fieldCount: fieldCount, fileInputCount: fileInputCount };
  })()`);
}

/**
 * Find the first `input`/`textarea` whose attributes match any of the
 * synonyms. Match is `(name|id|placeholder|aria-label).toLowerCase()
 * .includes(synonym)`. Returns a fully-qualified selector the driver
 * can pass back into `page.type`.
 */
async function findFieldSelector(
  page: PuppeteerPage,
  synonyms: ReadonlyArray<string>,
): Promise<string | null> {
  // Serialise the synonym list into the function body — Puppeteer's
  // string-evaluate form does not accept extra args. The synonyms are
  // already a short, controlled list (see `buildFieldSpecs`); inlining
  // them is safe.
  const synLit = JSON.stringify(synonyms);
  return page.evaluate(`(() => {
    const syns = ${synLit};
    const nodes = Array.from(
      document.querySelectorAll(
        'input:not([type="hidden"]):not([type="file"]):not([type="submit"]), textarea',
      ),
    );
    function cssEscape(s) { return s.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1"); }
    for (const n of nodes) {
      const haystack = [
        n.getAttribute("name") || "",
        n.id || "",
        n.getAttribute("placeholder") || "",
        n.getAttribute("aria-label") || "",
      ].join(" ").toLowerCase();
      if (syns.some(function (s) { return haystack.indexOf(s) >= 0; })) {
        if (n.id) return "#" + cssEscape(n.id);
        if (n.getAttribute("name")) {
          const name = n.getAttribute("name");
          return n.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        }
      }
    }
    return null;
  })()`);
}

async function findFileInputSelector(
  page: PuppeteerPage,
): Promise<string | null> {
  return page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    for (const n of inputs) {
      if (n.id) return "#" + n.id.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
      const name = n.getAttribute("name");
      if (name) return 'input[type="file"][name="' + name.replace(/"/g, '\\\\"') + '"]';
    }
    return inputs.length > 0 ? 'input[type="file"]' : null;
  })()`);
}

async function findSubmitSelector(page: PuppeteerPage): Promise<string | null> {
  return page.evaluate(`(() => {
    const candidates = Array.from(
      document.querySelectorAll(
        'button[type="submit"], input[type="submit"], button.btn-primary, button[aria-label*="submit" i]',
      ),
    );
    const visible = candidates.find(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (!visible) return null;
    if (visible.id) return "#" + visible.id.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
    if (visible.tagName.toLowerCase() === "button") return 'button[type="submit"]';
    return 'input[type="submit"]';
  })()`);
}

async function detectConfirmation(
  page: PuppeteerPage,
  budgetMs: number,
): Promise<{ headline: string } | null> {
  // Give the page a short window to settle after submit click. If the
  // budget is exhausted we still take one snapshot — better than
  // returning nothing.
  const settle = Math.min(5_000, Math.max(0, budgetMs));
  if (settle > 0) await new Promise((res) => setTimeout(res, settle));
  let body: string;
  try {
    body = (await page.content()).toLowerCase();
  } catch {
    return null;
  }
  for (const sig of CONFIRMATION_SIGNATURES) {
    if (body.includes(sig.bodyText)) {
      return { headline: sig.headline };
    }
  }
  return null;
}

function buildFieldSpecs(applicant: BrowserApplyInput["applicant"]): FieldSpec[] {
  return [
    {
      fieldId: "first-name",
      fieldLabel: "First name",
      synonyms: ["first_name", "firstname", "first-name", "given_name"],
      value: applicant.firstName || null,
      redact: "none",
    },
    {
      fieldId: "last-name",
      fieldLabel: "Last name",
      synonyms: ["last_name", "lastname", "last-name", "family_name", "surname"],
      value: applicant.lastName || null,
      redact: "none",
    },
    {
      fieldId: "email",
      fieldLabel: "Email",
      synonyms: ["email"],
      value: applicant.email || null,
      redact: "email",
    },
    {
      fieldId: "phone",
      fieldLabel: "Phone",
      synonyms: ["phone", "mobile", "tel"],
      value: applicant.phone || null,
      redact: "phone",
    },
    {
      fieldId: "location",
      fieldLabel: "Location",
      synonyms: ["location", "city", "address"],
      value: applicant.location || null,
      redact: "none",
    },
    {
      fieldId: "linkedin",
      fieldLabel: "LinkedIn",
      synonyms: ["linkedin"],
      value: applicant.linkedinUrl || null,
      redact: "none",
    },
    {
      fieldId: "portfolio",
      fieldLabel: "Portfolio",
      synonyms: ["portfolio", "website"],
      value: applicant.portfolioUrl || null,
      redact: "none",
    },
    {
      fieldId: "github",
      fieldLabel: "GitHub",
      synonyms: ["github"],
      value: applicant.githubUrl || null,
      redact: "none",
    },
  ];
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
  buildFieldSpecs,
  CONFIRMATION_SIGNATURES,
};
