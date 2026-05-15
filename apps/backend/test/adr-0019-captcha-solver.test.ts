import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { AppConfig } from "../src/config.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import {
  CaptchaSolverService,
  type CaptchaChallenge,
  type SolveRequest,
} from "../src/services/captcha/solver.js";
import type {
  CaptchaProvider,
  SolveResult,
} from "../src/services/captcha/types.js";

/**
 * Coverage for ADR-0019 Band A — the CAPTCHA solver service.
 *
 *   1. Kill switch off (CAPTCHA_SOLVER_LIVE=false) → refused / not-configured.
 *   2. Parent action class outside Band A → refused / not-allowlisted.
 *   3. (Action, challenge) pair not in allowlist → refused / not-allowlisted.
 *   4. Same (parentActionId, challengeInstanceId) twice → already-attempted.
 *   5. >3 solves / 60s → rate-limited.
 *   6. >50 solves / 24h → rate-limited.
 *   7. Provider returns solved → solved + audit entry.
 *   8. Every outcome appends exactly one audit entry with the schema in
 *      ADR-0019 §"Audit schema" (no responseToken / sitekey / image).
 */

class FakeProvider implements CaptchaProvider {
  readonly name = "2captcha";
  result: Omit<SolveResult, "latencyMs"> = {
    outcome: "solved",
    responseToken: "fake-response-token-1234567890",
  };
  callCount = 0;

  async solve(): Promise<Omit<SolveResult, "latencyMs">> {
    this.callCount++;
    return this.result;
  }
}

class FakeClock {
  now() {
    return this.t;
  }
  constructor(public t: number = 0) {}
  advance(ms: number) {
    this.t += ms;
  }
}

function liveCaptchaConfig(
  overrides: Partial<AppConfig["captcha"]> = {},
): AppConfig {
  const allowlist = new Map<string, Set<string>>();
  allowlist.set(
    "jobs.application.apply",
    new Set(["recaptcha-v2", "hcaptcha"]),
  );
  return {
    captcha: {
      live: true,
      provider: "2captcha",
      apiKey: "test-key",
      timeoutMs: 60_000,
      allowlist: allowlist as ReadonlyMap<string, ReadonlySet<string>>,
      ...overrides,
    },
  } as unknown as AppConfig;
}

function mkChallenge(over: Partial<CaptchaChallenge> = {}): CaptchaChallenge {
  return {
    type: "recaptcha-v2",
    sitekey: "6Lc-fakekey-for-tests",
    pageUrl: "https://boards.greenhouse.io/acme/jobs/4001234",
    surfaceHost: "boards.greenhouse.io",
    challengeInstanceId: "recaptcha-v2:6Lc-fakekey-for-tests",
    ...over,
  };
}

function mkReq(over: Partial<SolveRequest> = {}): SolveRequest {
  return {
    parentActionClass: "jobs.application.apply",
    parentActionId: `app-${Math.random().toString(36).slice(2)}`,
    challenge: mkChallenge(),
    ...over,
  };
}

describe("CaptchaSolverService — kill switch", () => {
  it("refuses with not-configured when live=false", async () => {
    const cfg = liveCaptchaConfig({ live: false });
    const audit = new InMemoryAuditLog(100);
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: new FakeProvider(),
    });
    const out = await solver.solve(mkReq());
    assert.equal(out.outcome, "refused");
    assert.equal(out.errorClass, "not-configured");
    const entries = audit.list({ limit: 10 }).entries;
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.actionClass, "waz.captcha.solve");
    assert.equal(entries[0]!.outcome, "denied");
  });

  it("refuses when the provider is null even with live=true", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: null,
    });
    const out = await solver.solve(mkReq());
    assert.equal(out.outcome, "refused");
    assert.equal(out.errorClass, "not-configured");
  });
});

describe("CaptchaSolverService — Band A enforcement", () => {
  it("refuses when parentActionClass is outside Band A", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
    });
    const out = await solver.solve(
      mkReq({ parentActionClass: "gmail.message.send" }),
    );
    assert.equal(out.outcome, "refused");
    assert.equal(out.errorClass, "not-allowlisted");
    assert.equal(provider.callCount, 0, "provider must not be invoked");
  });

  it("refuses when (action, challenge) pair is missing from the allowlist", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
    });
    const out = await solver.solve(
      mkReq({ challenge: mkChallenge({ type: "turnstile" }) }),
    );
    assert.equal(out.outcome, "refused");
    assert.equal(out.errorClass, "not-allowlisted");
    assert.equal(provider.callCount, 0);
  });
});

describe("CaptchaSolverService — idempotency", () => {
  it("refuses a second solve for the same (parentActionId, challengeInstanceId)", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
    });
    const req = mkReq();
    const first = await solver.solve(req);
    assert.equal(first.outcome, "solved");
    const second = await solver.solve(req);
    assert.equal(second.outcome, "refused");
    assert.equal(second.errorClass, "already-attempted");
    assert.equal(provider.callCount, 1, "provider must be hit exactly once");
  });
});

describe("CaptchaSolverService — rate limit", () => {
  it("refuses with rate-limited after >3 calls within 60s", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    const clock = new FakeClock(1_000_000);
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
      clock,
    });
    const a = await solver.solve(
      mkReq({ parentActionId: "app-1", challenge: mkChallenge({ challengeInstanceId: "i1" }) }),
    );
    const b = await solver.solve(
      mkReq({ parentActionId: "app-2", challenge: mkChallenge({ challengeInstanceId: "i2" }) }),
    );
    const c = await solver.solve(
      mkReq({ parentActionId: "app-3", challenge: mkChallenge({ challengeInstanceId: "i3" }) }),
    );
    const d = await solver.solve(
      mkReq({ parentActionId: "app-4", challenge: mkChallenge({ challengeInstanceId: "i4" }) }),
    );
    assert.equal(a.outcome, "solved");
    assert.equal(b.outcome, "solved");
    assert.equal(c.outcome, "solved");
    assert.equal(d.outcome, "refused");
    assert.equal(d.errorClass, "rate-limited");
  });

  it("recovers from the 60s floor after the window slides", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    const clock = new FakeClock(1_000_000);
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
      clock,
    });
    for (let i = 0; i < 3; i++) {
      const out = await solver.solve(
        mkReq({
          parentActionId: `app-${i}`,
          challenge: mkChallenge({ challengeInstanceId: `i${i}` }),
        }),
      );
      assert.equal(out.outcome, "solved");
    }
    clock.advance(61_000);
    const recovered = await solver.solve(
      mkReq({
        parentActionId: "app-99",
        challenge: mkChallenge({ challengeInstanceId: "i99" }),
      }),
    );
    assert.equal(recovered.outcome, "solved");
  });
});

describe("CaptchaSolverService — solved outcome", () => {
  it("returns the response token and audit-logs the integer length only", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    provider.result = {
      outcome: "solved",
      responseToken: "x".repeat(431),
    };
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
    });
    const out = await solver.solve(mkReq());
    assert.equal(out.outcome, "solved");
    assert.equal(out.responseToken, "x".repeat(431));
    const entries = audit.list({ limit: 10 }).entries;
    assert.equal(entries.length, 1);
    const entry = entries[0]!;
    assert.equal(entry.actionClass, "waz.captcha.solve");
    assert.equal(entry.outcome, "success");
    assert.equal(entry.riskClass, "medium");
    // Critical: the actual token must NOT appear anywhere in the audit entry.
    const serialized = JSON.stringify(entry);
    assert.ok(
      !serialized.includes(provider.result.responseToken!),
      "audit entry must NOT contain the response token",
    );
    assert.equal((entry.detail as { responseTokenLength: number }).responseTokenLength, 431);
  });
});

describe("CaptchaSolverService — provider error", () => {
  it("maps a provider error onto an audit-logged failure", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider = new FakeProvider();
    provider.result = { outcome: "error", errorClass: "provider-down" };
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
    });
    const out = await solver.solve(mkReq());
    assert.equal(out.outcome, "error");
    assert.equal(out.errorClass, "provider-down");
    const entry = audit.list({ limit: 10 }).entries[0]!;
    assert.equal(entry.outcome, "failure");
    assert.equal(
      (entry.detail as { errorClass: string }).errorClass,
      "provider-down",
    );
  });

  it("never throws even when the provider throws internally", async () => {
    const cfg = liveCaptchaConfig();
    const audit = new InMemoryAuditLog(100);
    const provider: CaptchaProvider = {
      name: "2captcha",
      async solve() {
        throw new Error("provider exploded");
      },
    };
    const solver = new CaptchaSolverService(cfg, audit, {
      providerOverride: provider,
    });
    const out = await solver.solve(mkReq());
    assert.equal(out.outcome, "error");
    assert.equal(out.errorClass, "unknown");
  });
});
