import {
  DEFAULT_BROWSER_APPLY_CONFIG,
  type BrowserApplyConfig,
  type BrowserApplyInput,
  type BrowserApplyPort,
  type BrowserApplyProgressCallback,
  type BrowserApplyResult,
} from "../browser-apply-port.js";
import type { CaptchaSolverService } from "../../captcha/solver.js";
import type {
  PuppeteerBrowser,
  PuppeteerLike,
} from "../_browser-puppeteer-types.js";

import { runApply, type PipelineContext } from "./_pipeline.js";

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
 *
 * The pipeline body lives in ./_pipeline.ts so this file stays a
 * thin shell that owns lifecycle (constructor + lazy puppeteer load +
 * shutdown). Behavior is identical to the pre-refactor single-file
 * driver.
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
    const ctx: PipelineContext = {
      loadPuppeteer: () => this.loadPuppeteer(),
      getBrowser: () => this.browser,
      setBrowser: (b) => {
        this.browser = b;
      },
      captchaSolver: this.captchaSolver,
    };
    return runApply(ctx, input, onProgress, cfg);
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
