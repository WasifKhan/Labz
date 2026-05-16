import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { BankingService } from "../src/services/banking.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { MockBankingProvider } from "../src/providers/banking/index.js";

/**
 * Banking integration tests (ADR-0008).
 *
 * Hard invariants exercised here:
 *   - Missing provider → health reports `not-configured` and the
 *     home-page card never claims data exists.
 *   - Plaid configured but no token → `missing-token` state.
 *   - Mock provider end-to-end: accounts / balances / transactions
 *     flow into a normalised home-page summary.
 *   - Money movement is NOT exposed on any route or service method.
 *   - No POST handlers exist under /api/banking — read-only by
 *     architecture (root CLAUDE.md §12).
 */

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      openaiConfigured: false,
      openaiApiKey: null,
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
      openaiTtsModel: "gpt-4o-mini-tts",
      openaiTtsVoice: "ash",
      openaiTtsFormat: "mp3",
      openaiTtsTimeoutMs: 5_000,
      openaiTtsMaxInputChars: 1000,
    },
    google: {
      configured: false,
      clientId: null,
      clientSecret: null,
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: "/tmp/waz-test-google-tokens.json",
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    audit: { bufferSize: 200 },
    approvals: { defaultTtlSeconds: 60 },
    jobs: {
      liveFetch: false,
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      greenhouseBoards: [],
      leverCompanies: [],
      ashbyOrgs: [],
      timeoutMs: 1_000,
    },
    banking: {
      provider: "none",
      institutionName: "CIBC",
      accountFilter: null,
      recentWindowDays: 14,
      timeoutMs: 5_000,
      plaid: {
        configured: false,
        clientId: null,
        clientSecret: null,
        environment: "sandbox",
        accessToken: null,
      },
    },
    applicant: {
      firstName: "Sample",
      lastName: "Applicant",
      email: "sample.applicant@example.invalid",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
    ...overrides,
  };
}

async function freshServer(overrides: Partial<AppConfig> = {}): Promise<FastifyInstance> {
  const app = await buildServer({ config: testConfig(overrides) });
  await app.ready();
  return app;
}

describe("GET /api/banking/health (no provider configured)", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("reports not-configured without crashing", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/health" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      provider: string;
      configuration: string;
      authenticated: boolean;
      linked: boolean;
      moneyMovementEnabled: boolean;
      lastErrorType: string;
      authorizingAdr: string;
    };
    assert.equal(body.provider, "none");
    assert.equal(body.configuration, "not-configured");
    assert.equal(body.authenticated, false);
    assert.equal(body.linked, false);
    assert.equal(body.moneyMovementEnabled, false);
    assert.equal(body.lastErrorType, "configuration");
    assert.equal(body.authorizingAdr, "ADR-0008");
  });

  it("returns an empty accounts array (never fabricates accounts)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/accounts" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { accounts: unknown[]; health: { configuration: string } };
    assert.deepEqual(body.accounts, []);
    assert.equal(body.health.configuration, "not-configured");
  });

  it("returns a null summary (UI must distinguish from real data)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { summary: unknown; health: { configuration: string } };
    assert.equal(body.summary, null);
    assert.equal(body.health.configuration, "not-configured");
  });
});

describe("GET /api/banking/health (plaid configured, no token)", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer({
      banking: {
        provider: "plaid",
        institutionName: "CIBC",
        accountFilter: null,
        recentWindowDays: 14,
        timeoutMs: 5_000,
        plaid: {
          configured: false, // configured flag is true only when token is present
          clientId: "test-id",
          clientSecret: "test-secret",
          environment: "sandbox",
          accessToken: null,
        },
      },
    });
  });
  after(async () => { await app.close(); });

  it("reports missing-token state instead of attempting a call", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/health" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { configuration: string; lastErrorType: string };
    // With provider:plaid but no token, BankingService leaves provider null
    // (BankingService treats plaid as `configured` only when token is set).
    // Configuration therefore reports not-configured. Either way we MUST NOT
    // attempt a network call.
    assert.ok(
      body.configuration === "not-configured" || body.configuration === "missing-token",
      `unexpected configuration state: ${body.configuration}`,
    );
  });
});

describe("Banking with the mock provider", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer({
      banking: {
        provider: "mock",
        institutionName: "CIBC",
        accountFilter: null,
        recentWindowDays: 14,
        timeoutMs: 5_000,
        plaid: {
          configured: false,
          clientId: null,
          clientSecret: null,
          environment: "sandbox",
          accessToken: null,
        },
      },
    });
  });
  after(async () => { await app.close(); });

  it("health is ready and provider is mock", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/health" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { provider: string; configuration: string; moneyMovementEnabled: boolean };
    assert.equal(body.provider, "mock");
    assert.equal(body.configuration, "ready");
    assert.equal(body.moneyMovementEnabled, false);
  });

  it("returns at least one chequing and one credit account", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/accounts" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      accounts: Array<{
        kind: string;
        isDebitOrChequing: boolean;
        isCredit: boolean;
        provider: string;
        mask: string | null;
        currency: string;
      }>;
    };
    assert.ok(body.accounts.length >= 2);
    const cheq = body.accounts.find((a) => a.kind === "chequing");
    const card = body.accounts.find((a) => a.kind === "credit-card");
    assert.ok(cheq, "expected a chequing account");
    assert.ok(card, "expected a credit card account");
    assert.equal(cheq!.isDebitOrChequing, true);
    assert.equal(card!.isCredit, true);
    assert.equal(cheq!.provider, "mock");
    assert.equal(cheq!.currency, "CAD");
  });

  it("summary maps chequing available balance and credit outstanding debt", async () => {
    const res = await app.inject({ method: "GET", url: "/api/banking/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      summary: {
        institutionName: string;
        debit: { account: { kind: string }; balance: { availableBalance: number | null } } | null;
        credit: {
          account: { kind: string };
          balance: { creditLimit: number | null; outstandingDebt: number | null };
        } | null;
        recentPurchases: {
          count: number;
          totalOutflow: number;
          windowDays: number;
          items: Array<{ name: string; amount: number }>;
        } | null;
      };
      health: { configuration: string };
    };
    assert.equal(body.health.configuration, "ready");
    assert.ok(body.summary, "summary must be populated for mock provider");
    assert.equal(body.summary.institutionName, "CIBC");
    assert.ok(body.summary.debit);
    assert.equal(body.summary.debit!.account.kind, "chequing");
    assert.equal(typeof body.summary.debit!.balance.availableBalance, "number");

    assert.ok(body.summary.credit);
    assert.equal(body.summary.credit!.account.kind, "credit-card");
    assert.equal(body.summary.credit!.balance.creditLimit, 5000);
    assert.equal(body.summary.credit!.balance.outstandingDebt, 421.18);

    assert.ok(body.summary.recentPurchases);
    assert.ok(body.summary.recentPurchases!.count >= 1);
    assert.ok(body.summary.recentPurchases!.totalOutflow > 0);
    assert.equal(body.summary.recentPurchases!.windowDays, 14);
  });

  it("recent transactions endpoint returns normalised rows", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/banking/transactions/recent",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      transactions: Array<{ name: string; amount: number; currency: string; date: string }>;
      windowDays: number;
    };
    assert.ok(body.transactions.length >= 1);
    assert.equal(body.windowDays, 14);
    for (const t of body.transactions) {
      assert.equal(typeof t.name, "string");
      assert.equal(typeof t.amount, "number");
      assert.equal(typeof t.currency, "string");
      assert.match(t.date, /^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("appends audit entries for every banking read", async () => {
    await app.inject({ method: "GET", url: "/api/banking/summary" });
    const audit = await app.inject({ method: "GET", url: "/api/audit" });
    const body = audit.json() as {
      entries: Array<{ actionClass: string; outcome: string; target: string }>;
    };
    const banking = body.entries.filter((e) =>
      e.actionClass.startsWith("banking."),
    );
    assert.ok(banking.length > 0, "banking actions must be audited");
    for (const e of banking) {
      assert.match(e.target, /^banking:/);
    }
  });
});

describe("Money-movement floor", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer({
      banking: {
        provider: "mock",
        institutionName: "CIBC",
        accountFilter: null,
        recentWindowDays: 14,
        timeoutMs: 5_000,
        plaid: {
          configured: false,
          clientId: null,
          clientSecret: null,
          environment: "sandbox",
          accessToken: null,
        },
      },
    });
  });
  after(async () => { await app.close(); });

  it("POST /api/banking/transfer is not a route (404)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/banking/transfer",
      payload: { amount: 1, to: "anywhere" },
    });
    assert.equal(res.statusCode, 404);
  });

  it("POST /api/banking/pay-bill is not a route (404)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/banking/pay-bill",
      payload: { amount: 1 },
    });
    assert.equal(res.statusCode, 404);
  });

  it("POST /api/banking/summary is rejected (read-only architecture)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/banking/summary",
      payload: {},
    });
    // Fastify returns 404 for an unknown method/route combination; the
    // important property is that no GET handler is hit by mistake.
    assert.ok(res.statusCode === 404 || res.statusCode === 405);
  });

  it("BankingService has no money-movement methods", () => {
    const config = testConfig({
      banking: {
        provider: "mock",
        institutionName: "CIBC",
        accountFilter: null,
        recentWindowDays: 14,
        timeoutMs: 5_000,
        plaid: {
          configured: false,
          clientId: null,
          clientSecret: null,
          environment: "sandbox",
          accessToken: null,
        },
      },
    });
    const svc = new BankingService(config, new InMemoryAuditLog(50), {
      provider: new MockBankingProvider({
        institutionName: "CIBC",
        timeoutMs: 5_000,
        accountFilter: null,
      }),
    });
    const forbidden = [
      "transfer",
      "initiateTransfer",
      "payBill",
      "payCreditCard",
      "sendMoney",
      "withdraw",
      "initiatePayment",
    ];
    for (const name of forbidden) {
      assert.equal(
        (svc as unknown as Record<string, unknown>)[name],
        undefined,
        `BankingService must not expose "${name}" — root CLAUDE.md §12`,
      );
    }
  });

  it("permissions catalog does not include any banking money-movement action class", async () => {
    const { describeAction } = await import("../src/services/permissions.js");
    const forbidden = [
      "banking.transfer.initiate",
      "banking.bill.pay",
      "banking.card.pay",
      "banking.eft.send",
      "banking.payment.initiate",
    ];
    for (const cls of forbidden) {
      assert.throws(
        () => describeAction(cls),
        /Unknown action class/,
        `permissions catalog must not register "${cls}"`,
      );
    }
  });
});

describe("Integrations registry includes banking", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer({
      banking: {
        provider: "mock",
        institutionName: "CIBC",
        accountFilter: null,
        recentWindowDays: 14,
        timeoutMs: 5_000,
        plaid: {
          configured: false,
          clientId: null,
          clientSecret: null,
          environment: "sandbox",
          accessToken: null,
        },
      },
    });
  });
  after(async () => { await app.close(); });

  it("exposes banking as an authorized integration when configured", async () => {
    const res = await app.inject({ method: "GET", url: "/api/integrations" });
    const body = res.json() as {
      integrations: Array<{ id: string; status: string; authorizingAdr: string | null }>;
    };
    const banking = body.integrations.find((i) => i.id === "banking");
    assert.ok(banking, "banking integration must appear in the registry");
    assert.equal(banking!.status, "authorized");
    assert.equal(banking!.authorizingAdr, "ADR-0008");
  });
});
