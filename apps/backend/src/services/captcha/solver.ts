import type { AppConfig } from "../../config.js";
import type { AuditLog } from "../audit.js";
import { TwoCaptchaProvider } from "./providers/twocaptcha.js";
import type {
  CaptchaChallenge,
  CaptchaProvider,
  SolveErrorClass,
  SolveOutcome,
  SolveRequest,
  SolveResult,
} from "./types.js";

export type { CaptchaChallenge, SolveRequest, SolveResult } from "./types.js";

/**
 * CAPTCHA solver service (ADR-0019 Band A).
 *
 * Single public method `solve()` enforces every safety lever the ADR
 * encodes — kill switch, per-(action, challenge) allowlist, local
 * rate-limit floor, idempotency, audit-on-every-attempt — and
 * dispatches to the configured provider adapter. Outside `Band A`
 * (any `parentActionClass` other than `jobs.application.*`) the
 * service refuses the call before touching the provider.
 *
 * The service writes one audit entry per call regardless of outcome.
 * The audit `detail` carries the ADR-0019 §"Audit schema" fields; the
 * response token, sitekey, page URL, and challenge image are never
 * recorded.
 */

const BAND_A_PARENTS: ReadonlySet<string> = new Set([
  "jobs.application.apply",
  "jobs.application.submit",
]);

/** Rate-limit floor per ADR-0019 §"Rate limit". */
const RATE_LIMIT_60S = 3;
const RATE_LIMIT_24H = 50;

const MINUTE_MS = 60 * 1_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface CaptchaSolverOptions {
  /** Replace the provider for tests. */
  providerOverride?: CaptchaProvider | null;
  /** Replace the clock for tests. */
  clock?: { now(): number };
}

const OUTCOME_TO_AUDIT: Record<
  SolveOutcome,
  "success" | "failure" | "denied" | "timed-out"
> = {
  solved: "success",
  timeout: "timed-out",
  refused: "denied",
  error: "failure",
};

export class CaptchaSolverService {
  private readonly provider: CaptchaProvider | null;
  private readonly clock: { now(): number };
  /** Per-process rate-limit window (timestamps of recent solve calls). */
  private readonly recent: number[] = [];
  /**
   * Idempotency cache. Keyed by `${parentActionId}:${challengeInstanceId}`.
   * Bounded — we evict the oldest 500 entries when over 5000.
   */
  private readonly seen = new Map<string, SolveOutcome>();
  private readonly seenInsertionOrder: string[] = [];

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    opts: CaptchaSolverOptions = {},
  ) {
    this.clock = opts.clock ?? { now: () => Date.now() };
    const captcha = config.captcha;
    if (opts.providerOverride !== undefined) {
      this.provider = opts.providerOverride;
    } else if (
      captcha &&
      captcha.live &&
      captcha.provider === "2captcha" &&
      captcha.apiKey
    ) {
      this.provider = new TwoCaptchaProvider({ apiKey: captcha.apiKey });
    } else {
      this.provider = null;
    }
  }

  /**
   * True when the solver is fully configured AND the kill switch is
   * on. Callers may use this for a cheap "should I even extract the
   * sitekey?" gate; `solve()` re-checks every guard regardless.
   */
  isLive(): boolean {
    return Boolean(this.config.captcha?.live) && this.provider !== null;
  }

  async solve(req: SolveRequest): Promise<SolveResult> {
    const started = this.clock.now();
    const baseDetail = {
      parentActionClass: req.parentActionClass,
      parentActionId: req.parentActionId,
      provider: this.config.captcha?.provider ?? "none",
      challengeType: req.challenge.type,
      surfaceHost: req.challenge.surfaceHost,
    };

    const refuse = (errorClass: SolveErrorClass): SolveResult => {
      const latencyMs = this.clock.now() - started;
      this.appendAudit({
        ...baseDetail,
        outcome: "refused",
        errorClass,
        responseTokenLength: 0,
        latencyMs,
      });
      return { outcome: "refused", errorClass, latencyMs };
    };

    // 1. Kill switch + provider configured.
    const captcha = this.config.captcha;
    if (!captcha || !captcha.live || this.provider === null) {
      return refuse("not-configured");
    }

    // 2. Band A: parent action class must be in the jobs.application.* set.
    if (!BAND_A_PARENTS.has(req.parentActionClass)) {
      return refuse("not-allowlisted");
    }

    // 3. Per-(action, challenge) allowlist.
    const allowed = captcha.allowlist.get(req.parentActionClass);
    if (!allowed || !allowed.has(req.challenge.type)) {
      return refuse("not-allowlisted");
    }

    // 4. Idempotency.
    const idemKey = `${req.parentActionId}:${req.challenge.challengeInstanceId}`;
    if (this.seen.has(idemKey)) {
      return refuse("already-attempted");
    }

    // 5. Rate limit.
    this.pruneRecent();
    if (this.recent.length >= RATE_LIMIT_24H) {
      return refuse("rate-limited");
    }
    const oneMinuteAgo = this.clock.now() - MINUTE_MS;
    const lastMinute = this.recent.filter((t) => t >= oneMinuteAgo).length;
    if (lastMinute >= RATE_LIMIT_60S) {
      return refuse("rate-limited");
    }

    // 6. Dispatch to provider.
    this.recent.push(this.clock.now());
    this.rememberIdem(idemKey, "solved"); // optimistic; updated below
    let providerResult: Omit<SolveResult, "latencyMs">;
    try {
      providerResult = await this.provider.solve(
        req.challenge,
        captcha.timeoutMs,
      );
    } catch {
      // Provider adapters MUST NOT throw; treat as a defensive failure.
      providerResult = { outcome: "error", errorClass: "unknown" };
    }

    const latencyMs = this.clock.now() - started;
    const responseTokenLength =
      providerResult.outcome === "solved" && providerResult.responseToken
        ? providerResult.responseToken.length
        : 0;

    this.rememberIdem(idemKey, providerResult.outcome);
    this.appendAudit({
      ...baseDetail,
      outcome: providerResult.outcome,
      errorClass: providerResult.errorClass,
      responseTokenLength,
      latencyMs,
    });

    if (providerResult.outcome === "solved" && providerResult.responseToken) {
      return {
        outcome: "solved",
        responseToken: providerResult.responseToken,
        latencyMs,
      };
    }
    return {
      outcome: providerResult.outcome,
      errorClass: providerResult.errorClass ?? "unknown",
      latencyMs,
    };
  }

  private pruneRecent(): void {
    const cutoff = this.clock.now() - DAY_MS;
    while (this.recent.length > 0 && this.recent[0]! < cutoff) {
      this.recent.shift();
    }
  }

  private rememberIdem(key: string, outcome: SolveOutcome): void {
    if (!this.seen.has(key)) {
      this.seenInsertionOrder.push(key);
    }
    this.seen.set(key, outcome);
    while (this.seenInsertionOrder.length > 5_000) {
      const dropped = this.seenInsertionOrder.shift();
      if (dropped) this.seen.delete(dropped);
    }
  }

  private appendAudit(detail: {
    parentActionClass: string;
    parentActionId: string;
    provider: string;
    challengeType: string;
    surfaceHost: string;
    outcome: SolveOutcome;
    errorClass?: SolveErrorClass;
    responseTokenLength: number;
    latencyMs: number;
  }): void {
    this.audit.append({
      actor: "backend.services.captcha",
      actionClass: "waz.captcha.solve",
      riskClass: "medium",
      reversibility: "irreversible",
      target: `${detail.surfaceHost}#${detail.challengeType}`,
      outcome: OUTCOME_TO_AUDIT[detail.outcome],
      detail: {
        parentActionClass: detail.parentActionClass,
        parentActionId: detail.parentActionId,
        provider: detail.provider,
        challengeType: detail.challengeType,
        surfaceHost: detail.surfaceHost,
        responseTokenLength: detail.responseTokenLength,
        latencyMs: detail.latencyMs,
        outcome: detail.outcome,
        ...(detail.errorClass ? { errorClass: detail.errorClass } : {}),
      },
    });
  }
}
