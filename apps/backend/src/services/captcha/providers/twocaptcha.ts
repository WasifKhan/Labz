import type {
  CaptchaChallenge,
  CaptchaProvider,
  SolveErrorClass,
  SolveResult,
} from "../types.js";

/**
 * 2Captcha provider adapter (ADR-0019 Band A).
 *
 * 2Captcha's classic REST API has two endpoints:
 *
 *   POST https://2captcha.com/in.php   — submit a challenge
 *     params: key, method=userrecaptcha|hcaptcha|turnstile,
 *             googlekey|sitekey, pageurl, json=1
 *     returns: {"status":1,"request":"<captcha_id>"} on success
 *
 *   GET  https://2captcha.com/res.php  — poll for the result
 *     params: key, action=get, id=<captcha_id>, json=1
 *     returns: {"status":0,"request":"CAPCHA_NOT_READY"} while pending
 *              {"status":1,"request":"<response_token>"} when ready
 *              {"status":0,"request":"ERROR_*"} on failure
 *
 * The adapter never throws. Transport errors, provider error strings,
 * and timeouts all map onto `SolveResult` shapes the solver service
 * understands.
 *
 * Per ADR-0019 §"Data classes" and §9 of the integration spec, this
 * adapter MUST NOT persist or log the response token, sitekey, or
 * page URL beyond what the integer-length audit entry the solver
 * writes already captures. Debug logging from this file is therefore
 * limited to outcome shape.
 */

const IN_URL = "https://2captcha.com/in.php";
const RES_URL = "https://2captcha.com/res.php";
const POLL_INTERVAL_MS = 5_000;
const INITIAL_DELAY_MS = 10_000;

interface TwoCaptchaInResponse {
  status: number;
  request: string;
}

interface TwoCaptchaResResponse {
  status: number;
  request: string;
}

function classifyError(raw: string): SolveErrorClass {
  const v = raw.toUpperCase();
  if (
    v === "ERROR_WRONG_USER_KEY" ||
    v === "ERROR_KEY_DOES_NOT_EXIST" ||
    v === "ERROR_ZERO_BALANCE"
  ) {
    return "provider-down";
  }
  if (v === "ERROR_NO_SLOT_AVAILABLE" || v === "ERROR_IP_BANNED") {
    return "quota-exhausted";
  }
  if (
    v === "ERROR_WRONG_GOOGLEKEY" ||
    v === "ERROR_PAGEURL" ||
    v.startsWith("ERROR_BAD_PARAMETERS")
  ) {
    return "unsupported-challenge";
  }
  if (
    v === "ERROR_CAPTCHA_UNSOLVABLE" ||
    v === "ERROR_BAD_DUPLICATES"
  ) {
    return "unknown";
  }
  return "unknown";
}

function methodFor(type: CaptchaChallenge["type"]): string | null {
  switch (type) {
    case "recaptcha-v2":
    case "recaptcha-v3":
      return "userrecaptcha";
    case "hcaptcha":
      return "hcaptcha";
    case "turnstile":
      return "turnstile";
    default:
      return null;
  }
}

export interface TwoCaptchaOptions {
  apiKey: string;
  /** Replace the global `fetch` for tests. */
  fetchImpl?: typeof fetch;
  /** Replace polling clocks for tests. */
  clock?: {
    now(): number;
    sleep(ms: number): Promise<void>;
  };
}

export class TwoCaptchaProvider implements CaptchaProvider {
  readonly name = "2captcha";

  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: {
    now(): number;
    sleep(ms: number): Promise<void>;
  };

  constructor(opts: TwoCaptchaOptions) {
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.clock = opts.clock ?? {
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    };
  }

  async solve(
    challenge: CaptchaChallenge,
    timeoutMs: number,
  ): Promise<Omit<SolveResult, "latencyMs">> {
    const method = methodFor(challenge.type);
    if (method === null) {
      return { outcome: "refused", errorClass: "unsupported-challenge" };
    }

    const deadline = this.clock.now() + timeoutMs;
    const remaining = () => Math.max(0, deadline - this.clock.now());

    // 1. Submit the challenge. Params are sent in the POST body so
    // the apiKey never appears in a URL (and therefore can't appear
    // in any URL-level proxy / access log, if one is ever added).
    const submitParams = new URLSearchParams();
    submitParams.set("key", this.apiKey);
    submitParams.set("method", method);
    submitParams.set("pageurl", challenge.pageUrl);
    submitParams.set("json", "1");
    if (challenge.type === "hcaptcha" || challenge.type === "turnstile") {
      submitParams.set("sitekey", challenge.sitekey);
    } else {
      submitParams.set("googlekey", challenge.sitekey);
    }

    let captchaId: string;
    try {
      const resp = await this.fetchImpl(IN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: submitParams.toString(),
        signal: AbortSignal.timeout(Math.min(remaining(), 15_000)),
      });
      if (!resp.ok) {
        return { outcome: "error", errorClass: "provider-down" };
      }
      const body = (await resp.json()) as TwoCaptchaInResponse;
      if (body.status !== 1) {
        return { outcome: "refused", errorClass: classifyError(body.request) };
      }
      captchaId = body.request;
    } catch (err) {
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      return {
        outcome: isTimeout ? "timeout" : "error",
        errorClass: isTimeout ? "network" : "network",
      };
    }

    // 2. Poll for the result.
    await this.clock.sleep(Math.min(INITIAL_DELAY_MS, remaining()));
    const resParams = new URLSearchParams();
    resParams.set("key", this.apiKey);
    resParams.set("action", "get");
    resParams.set("id", captchaId);
    resParams.set("json", "1");
    const resUrl = `${RES_URL}?${resParams.toString()}`;

    while (remaining() > 0) {
      try {
        const resp = await this.fetchImpl(resUrl, {
          method: "GET",
          signal: AbortSignal.timeout(Math.min(remaining(), 15_000)),
        });
        if (!resp.ok) {
          return { outcome: "error", errorClass: "provider-down" };
        }
        const body = (await resp.json()) as TwoCaptchaResResponse;
        if (body.status === 1) {
          return { outcome: "solved", responseToken: body.request };
        }
        if (body.request !== "CAPCHA_NOT_READY") {
          return { outcome: "refused", errorClass: classifyError(body.request) };
        }
      } catch (err) {
        const isTimeout =
          err instanceof Error &&
          (err.name === "TimeoutError" || err.name === "AbortError");
        if (!isTimeout) {
          return { outcome: "error", errorClass: "network" };
        }
        // Soft timeout on a single poll — keep polling until the overall deadline.
      }
      if (remaining() <= POLL_INTERVAL_MS) break;
      await this.clock.sleep(POLL_INTERVAL_MS);
    }

    return { outcome: "timeout", errorClass: "network" };
  }
}
