import type {
  ApplicationProgressStep,
  ApplicationValidationEvidence,
  JobProviderId,
} from "@waz/contracts";

/**
 * Browser-apply port (ADR-0018).
 *
 * The port abstracts the actual Puppeteer driver so the JobsService
 * stays testable without pulling Chromium into `node:test`. Real
 * Puppeteer lives in `puppeteer-driver.ts`; tests substitute an
 * in-process fake. The port is intentionally small — a single
 * `apply()` method that drives the entire flow and streams progress
 * events through a callback.
 *
 * Hard rules baked into every implementation:
 *
 *   1. **Host allowlist.** Implementations MUST refuse to navigate to
 *      a URL whose host is not on the per-provider allowlist returned
 *      by `allowedHosts(provider)`. A disallowed host yields
 *      `outcome: "disallowed-host"` and no network activity.
 *   2. **CAPTCHA / auth pre-submit scan.** Before clicking submit, the
 *      driver MUST scan the DOM for known anti-bot widgets and login
 *      prompts. A positive match short-circuits the apply with
 *      `outcome: "captcha_blocked" | "auth_blocked"` and never fires
 *      a submit click.
 *   3. **No credential capture.** Implementations MUST NEVER read
 *      `value` from `input[type="password"]` and MUST NEVER persist
 *      DOM bodies or raw field values. Progress notes carry masked
 *      values only.
 *   4. **Hard timeout.** The whole `apply()` call MUST honour
 *      `cfg.totalTimeoutMs` (default 90s). Past the cap, the
 *      implementation returns `outcome: "timeout"`.
 */

export type BrowserApplyOutcome =
  | "submitted"
  | "captcha_blocked"
  | "auth_blocked"
  | "manual-review-required"
  | "disallowed-host"
  | "form-not-detected"
  | "submit-failed"
  | "timeout"
  | "driver-unavailable";

export interface BrowserApplyInput {
  provider: JobProviderId;
  /** Public posting URL the driver navigates to. */
  postingUrl: string;
  /**
   * Durable id of the parent `jobs.application.apply` attempt this
   * call is acting under. Used as `parentActionId` in ADR-0019
   * `waz.captcha.solve` audit entries when the CAPTCHA solver fires;
   * does not change driver behavior when the solver is not invoked.
   * Production callers MUST supply a non-empty id (the attempt
   * record's primary key); the solver service's idempotency key is a
   * blind concatenation of this and the challenge instance id, so an
   * empty string here collapses every empty-id call onto the same
   * idempotency slot. Tests that pass empty values must use unique
   * challenge ids per call.
   */
  parentActionId: string;
  /** Applicant fields the driver fills (raw, NOT masked — driver masks for logs). */
  applicant: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    location: string | null;
    linkedinUrl: string | null;
    portfolioUrl: string | null;
    githubUrl: string | null;
    salaryExpectation?: string | null;
  };
  /** Resume bytes when available; null forces the URL-field fallback. */
  resume: {
    bytes: Uint8Array | null;
    filename: string;
    mimeType: string;
    webViewLink: string | null;
  } | null;
}

export interface BrowserApplyResult {
  outcome: BrowserApplyOutcome;
  /** Final HTTP-ish status the driver observed (response status / nav status). */
  finalStatus: number | null;
  /** Short, safe-for-display reason. */
  reason: string;
  /** Confirmation-page evidence when `outcome === "submitted"`. */
  confirmationEvidence: ApplicationValidationEvidence | null;
  /**
   * Final ordered step trail the driver emitted. Same shape the
   * `ApplicationRecord.progressSteps` carries; persisted by the
   * caller.
   */
  steps: ApplicationProgressStep[];
}

export type BrowserApplyProgressCallback = (
  step: ApplicationProgressStep,
) => void | Promise<void>;

export interface BrowserApplyConfig {
  /** Per-apply hard ceiling. Default 90_000ms. */
  totalTimeoutMs: number;
  /** Per-action timeout (navigate, click, type). Default 15_000ms. */
  actionTimeoutMs: number;
  /** Force headless or headful. Default: true (headless). */
  headless: boolean;
  /** Small reliability delay before/after DOM-dependent interactions. */
  interactionDelayMs: { min: number; max: number };
}

export interface BrowserApplyPort {
  /**
   * Drive one end-to-end apply. Streams progress steps via
   * `onProgress` AS the driver records them; the caller persists each
   * tick so the frontend's polling sees live updates.
   */
  apply(
    input: BrowserApplyInput,
    onProgress: BrowserApplyProgressCallback,
    cfg: BrowserApplyConfig,
  ): Promise<BrowserApplyResult>;

  /**
   * Tear down any browser context the port owns. Called once at server
   * shutdown. No-op for the fake port.
   */
  shutdown(): Promise<void>;
}

/**
 * Per-provider host allowlist. Anything else is rejected at the port
 * boundary with `disallowed-host`. The set is intentionally narrow:
 * the canonical job ID drives the per-provider routing, and the
 * driver only navigates to that provider's own embedding domain.
 */
export const ALLOWED_HOSTS: Record<JobProviderId, ReadonlySet<string>> = {
  greenhouse: new Set([
    "boards.greenhouse.io",
    "boards-api.greenhouse.io",
    "job-boards.greenhouse.io",
  ]),
  lever: new Set(["jobs.lever.co", "hire.lever.co"]),
  ashby: new Set(["jobs.ashbyhq.com"]),
  remotive: new Set(["remotive.com", "www.remotive.com"]),
  // RemoteOK listings point to the external apply URL on the
  // employer's own ATS. The browser-apply driver only navigates to
  // RemoteOK's own listing page if the canonical URL is itself a
  // remoteok.com page; otherwise the per-provider allowlist for the
  // resolved ATS host applies. ADR-0038.
  remoteok: new Set(["remoteok.com", "remoteok.io"]),
  // Himalayas, Jobicy, and Arbeitnow are discovery-only sources
  // (ADR-pending). Like RemoteOK, their listings point at an external
  // employer ATS; the per-provider allowlist below only covers the
  // source's own listing host. Browser-apply will short-circuit to
  // `needs_user_action` on these unless the canonical URL itself is
  // one of these hosts.
  himalayas: new Set(["himalayas.app", "www.himalayas.app"]),
  jobicy: new Set(["jobicy.com", "www.jobicy.com"]),
  arbeitnow: new Set(["www.arbeitnow.com", "arbeitnow.com"]),
};

/**
 * Check a URL against the per-provider allowlist. Used by every
 * implementation of `BrowserApplyPort` and by tests.
 */
export function hostIsAllowed(
  provider: JobProviderId,
  url: string,
): { ok: boolean; host: string | null } {
  let host: string | null = null;
  try {
    host = new URL(url).host.toLowerCase();
  } catch {
    return { ok: false, host: null };
  }
  const set = ALLOWED_HOSTS[provider];
  if (!set) return { ok: false, host };
  return { ok: set.has(host), host };
}

/** Default config a sensible apply uses. */
export const DEFAULT_BROWSER_APPLY_CONFIG: BrowserApplyConfig = {
  totalTimeoutMs: 90_000,
  actionTimeoutMs: 15_000,
  headless: true,
  interactionDelayMs: { min: 15, max: 60 },
};

/**
 * Mask a value for the progress trail. The browser driver uses the
 * same masking shape as the synthetic runner so the UI does not
 * notice a path change.
 */
export function maskForLog(value: string, kind: "email" | "phone" | "text"): string {
  if (!value) return "";
  if (kind === "email") {
    const at = value.indexOf("@");
    if (at <= 0) return mask(value);
    const local = value.slice(0, at);
    const domain = value.slice(at + 1);
    if (local.length <= 2) return `••@${domain}`;
    return `${local.slice(0, 2)}${"•".repeat(Math.max(2, local.length - 2))}@${domain}`;
  }
  if (kind === "phone") {
    const digits = value.replace(/\D/g, "");
    if (digits.length <= 4) return "•".repeat(digits.length);
    return `${"•".repeat(digits.length - 4)}${digits.slice(-4)}`;
  }
  return mask(value);
}

function mask(value: string): string {
  if (value.length <= 4) return "•".repeat(value.length);
  return `${value.slice(0, 2)}${"•".repeat(Math.max(2, value.length - 4))}${value.slice(-2)}`;
}

/**
 * Known anti-bot / login / MFA selectors. The driver scans the page
 * for any of these before clicking submit; a positive match
 * short-circuits the apply with `captcha_blocked` or `auth_blocked`.
 * Encoded here so tests can assert against the exact set without
 * driving a browser.
 */
export interface BlockerSignature {
  selector: string;
  kind: "captcha" | "auth";
  description: string;
}

export const BLOCKER_SIGNATURES: ReadonlyArray<BlockerSignature> = [
  {
    selector: 'iframe[src*="recaptcha"]',
    kind: "captcha",
    description: "Google reCAPTCHA challenge detected.",
  },
  {
    selector: 'iframe[src*="hcaptcha"]',
    kind: "captcha",
    description: "hCaptcha challenge detected.",
  },
  {
    selector: 'div.h-captcha',
    kind: "captcha",
    description: "hCaptcha widget detected.",
  },
  {
    selector: 'iframe[src*="challenges.cloudflare.com"]',
    kind: "captcha",
    description: "Cloudflare Turnstile challenge detected.",
  },
  {
    selector: 'iframe[src*="turnstile"]',
    kind: "captcha",
    description: "Cloudflare Turnstile challenge detected.",
  },
  {
    selector: 'input[type="password"]',
    kind: "auth",
    description: "Login wall: password input on the apply page.",
  },
  {
    selector: '[id*="otp" i]',
    kind: "auth",
    description: "MFA / OTP prompt detected.",
  },
  {
    selector: '[data-mfa]',
    kind: "auth",
    description: "MFA-tagged element detected.",
  },
];

export const TEST_ONLY = { mask };
