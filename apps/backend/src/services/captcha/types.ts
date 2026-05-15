/**
 * Shared types for the CAPTCHA solver (ADR-0019 Band A).
 *
 * The solver service depends only on these types — the 2Captcha
 * provider adapter and the puppeteer-driver caller both implement
 * against them so a future provider swap or driver swap stays inside
 * this file.
 */

/**
 * Challenge types the local code understands. The 2Captcha provider
 * may support a wider set; the solver service refuses any type not
 * listed here even when the provider would accept it. Adding a new
 * value here without an ADR amendment is a regression.
 */
export type ChallengeType =
  | "recaptcha-v2"
  | "recaptcha-v3"
  | "hcaptcha"
  | "turnstile";

export interface CaptchaChallenge {
  /** Challenge type, as detected by the caller (driver). */
  type: ChallengeType;
  /** Sitekey extracted from the page DOM (`data-sitekey` or iframe src param). */
  sitekey: string;
  /** Public URL of the page hosting the challenge. */
  pageUrl: string;
  /** Host of `pageUrl`, lowercased. Used for the audit entry. */
  surfaceHost: string;
  /**
   * Stable id per-challenge-instance. The solver uses this with
   * `parentActionId` to enforce one-solve-per-challenge idempotency.
   * Caller typically derives it from `${challengeType}:${sitekey}`.
   */
  challengeInstanceId: string;
}

export interface SolveRequest {
  /** Action class that triggered the solve (e.g., "jobs.application.apply"). */
  parentActionClass: string;
  /** Audit id of the parent action attempt. */
  parentActionId: string;
  challenge: CaptchaChallenge;
}

/**
 * ADR-0019 §"Audit schema" maps these to the AuditOutcome on the wire:
 *   "solved"  → "success"
 *   "timeout" → "timed-out"
 *   "refused" → "denied"
 *   "error"   → "failure"
 */
export type SolveOutcome = "solved" | "timeout" | "refused" | "error";

/**
 * Coarse error classes per ADR-0019 §"Audit schema". The solver service
 * fills these in for every outcome other than "solved"; callers may
 * surface them in a step note but MUST NOT log the response token,
 * sitekey, or page DOM.
 */
export type SolveErrorClass =
  | "provider-down"
  | "rate-limited"
  | "quota-exhausted"
  | "unsupported-challenge"
  | "network"
  | "not-allowlisted"
  | "not-configured"
  | "already-attempted"
  | "unknown";

export interface SolveResult {
  outcome: SolveOutcome;
  /** Present only when `outcome === "solved"`. Caller injects into the page. */
  responseToken?: string;
  /** Present whenever `outcome !== "solved"`. */
  errorClass?: SolveErrorClass;
  /** End-to-end solve latency in ms — included for caller-side logging. */
  latencyMs: number;
}

/**
 * Provider adapter contract. The solver service calls exactly one
 * method per request and writes a single audit entry around the call.
 * Provider adapters MUST NOT write audit entries themselves and MUST
 * NOT persist any challenge content.
 */
export interface CaptchaProvider {
  readonly name: string;
  /**
   * Submit a challenge and return either a response token or a coarse
   * failure class. The provider is responsible for honouring the
   * supplied timeout; an in-flight solve past the deadline must return
   * `outcome: "timeout"`. Adapters MUST NEVER throw — every transport
   * error is mapped onto a `SolveResult` with an `errorClass`.
   */
  solve(
    challenge: CaptchaChallenge,
    timeoutMs: number,
  ): Promise<Omit<SolveResult, "latencyMs">>;
}
