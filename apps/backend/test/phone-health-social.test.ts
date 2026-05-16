import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * Smoke tests for the phone / health / social integrations.
 *
 * Coverage:
 *   - Default (no provider configured) routes return safe empty
 *     shapes — never fabricated data.
 *   - Mock providers populate the summary / message / feed surfaces.
 *   - Send-message validates inputs (E.164, non-empty body, max
 *     length) before reaching the provider.
 *   - Draft → publish state transitions are recorded.
 *   - Unauthorized action classes never run (caught by
 *     services/permissions.ts).
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const cfg: AppConfig = {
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
    phone: {
      provider: "none",
      ownerPhoneNumber: null,
      timeoutMs: 5_000,
      twilio: {
        configured: false,
        accountSid: null,
        authToken: null,
        fromNumber: null,
      },
      mobileBridge: { bridgeUrl: null, bridgeToken: null },
    },
    health: {
      provider: "none",
      timeoutMs: 5_000,
      appleHealth: { bridgeUrl: null },
      googleFit: { configured: false, clientId: null, clientSecret: null },
      fitbit: { configured: false, clientId: null, clientSecret: null },
      oura: { configured: false, clientId: null, clientSecret: null },
    },
    social: {
      mockProviders: new Set(),
      timeoutMs: 5_000,
      instagram: { configured: false, clientId: null, clientSecret: null, accessToken: null },
      x: { configured: false, clientId: null, clientSecret: null, accessToken: null },
      youtube: { configured: false, clientId: null, clientSecret: null, accessToken: null },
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
  };
  return { ...cfg, ...overrides };
}

async function fresh(overrides: Partial<AppConfig> = {}): Promise<FastifyInstance> {
  const app = await buildServer({ config: baseConfig(overrides) });
  await app.ready();
  return app;
}

// ---------- Phone -----------------------------------------------------

describe("phone — provider 'none'", () => {
  let app: FastifyInstance;
  before(async () => { app = await fresh(); });
  after(async () => { await app.close(); });

  it("returns an empty summary without fabricating data", async () => {
    const res = await app.inject({ method: "GET", url: "/api/phone/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { status: { provider: string }; summary: unknown };
    assert.equal(body.status.provider, "none");
    assert.equal(body.summary, null);
  });

  it("returns 403 when attempting to send (no provider configured)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/phone/messages/send",
      payload: { toPhoneNumber: "+14165551234", body: "test" },
    });
    assert.equal(res.statusCode, 403);
  });
});

describe("phone — provider 'mock'", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await fresh({
      phone: {
        provider: "mock",
        ownerPhoneNumber: "+15555550100",
        timeoutMs: 5_000,
        twilio: { configured: false, accountSid: null, authToken: null, fromNumber: null },
        mobileBridge: { bridgeUrl: null, bridgeToken: null },
      },
    });
  });
  after(async () => { await app.close(); });

  it("summary returns fixtures with provider=mock", async () => {
    const res = await app.inject({ method: "GET", url: "/api/phone/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      status: { provider: string; connected: boolean };
      summary: { unreadCount: number; lastMessage: unknown };
    };
    assert.equal(body.status.provider, "mock");
    assert.equal(body.status.connected, true);
    assert.ok(body.summary.lastMessage !== null);
    assert.ok(typeof body.summary.unreadCount === "number");
  });

  it("messages returns recent fixtures", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/phone/messages?limit=5",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { messages: Array<{ id: string }> };
    assert.ok(body.messages.length > 0);
  });

  it("send validates E.164 recipient and rejects malformed numbers", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/phone/messages/send",
      payload: { toPhoneNumber: "not-a-number", body: "hi" },
    });
    assert.equal(res.statusCode, 400);
  });

  it("send rejects empty body", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/phone/messages/send",
      payload: { toPhoneNumber: "+14165551234", body: "  " },
    });
    // The Fastify schema catches empty body via minLength=1 (whitespace
    // makes it through schema; service throws validation_error).
    assert.ok(res.statusCode === 400);
  });

  it("send succeeds (mock echoes locally) and returns a queued result", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/phone/messages/send",
      payload: {
        toPhoneNumber: "+14165551234",
        toDisplayName: "Sara",
        body: "Hello from a mock phone.",
      },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      state: string;
      reason: string;
      auditId: string;
      message: { contact: { phoneNumberMasked: string }; bodyPreview: string };
    };
    assert.equal(body.state, "queued");
    assert.ok(body.auditId);
    assert.ok(body.message.contact.phoneNumberMasked.includes("1234"));
    // Body preview was kept; the masked number must not echo the raw
    // recipient back to the client unmasked.
    assert.ok(!body.message.contact.phoneNumberMasked.includes("+1416"));
  });
});

// ---------- Health ----------------------------------------------------

describe("health — provider 'none'", () => {
  let app: FastifyInstance;
  before(async () => { app = await fresh(); });
  after(async () => { await app.close(); });

  it("summary returns null without fabricating metrics", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { status: { provider: string }; summary: unknown };
    assert.equal(body.status.provider, "none");
    assert.equal(body.summary, null);
  });
});

describe("health — provider 'mock'", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await fresh({
      health: {
        provider: "mock",
        timeoutMs: 5_000,
        appleHealth: { bridgeUrl: null },
        googleFit: { configured: false, clientId: null, clientSecret: null },
        fitbit: { configured: false, clientId: null, clientSecret: null },
        oura: { configured: false, clientId: null, clientSecret: null },
      },
    });
  });
  after(async () => { await app.close(); });

  it("summary returns HR, sleep, activity fixtures", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      status: { provider: string; connected: boolean };
      summary: { heart: unknown; sleep: unknown; activity: unknown };
    };
    assert.equal(body.status.provider, "mock");
    assert.equal(body.status.connected, true);
    assert.ok(body.summary.heart);
    assert.ok(body.summary.sleep);
    assert.ok(body.summary.activity);
  });

  it("workouts respects the limit query", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/health/workouts?limit=2",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { workouts: unknown[] };
    assert.ok(body.workouts.length <= 2);
  });
});

// ---------- Social ----------------------------------------------------

describe("social — no platforms in mockProviders", () => {
  let app: FastifyInstance;
  before(async () => { app = await fresh(); });
  after(async () => { await app.close(); });

  it("summary returns a status entry per platform (instagram/x/youtube)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/social/summary" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      summaries: Array<{ platform: string; isConnected: boolean }>;
      statuses: Array<{ platform: string }>;
    };
    assert.equal(body.statuses.length, 3);
    for (const s of body.summaries) {
      assert.equal(s.isConnected, false);
    }
  });

  it("publishing without a draft id returns 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/social/publish",
      payload: {},
    });
    assert.equal(res.statusCode, 400);
  });
});

describe("social — all platforms mocked", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await fresh({
      social: {
        mockProviders: new Set(["instagram", "x", "youtube"]),
        timeoutMs: 5_000,
        instagram: { configured: false, clientId: null, clientSecret: null, accessToken: null },
        x: { configured: false, clientId: null, clientSecret: null, accessToken: null },
        youtube: { configured: false, clientId: null, clientSecret: null, accessToken: null },
      },
    });
  });
  after(async () => { await app.close(); });

  it("feed returns mock posts across platforms", async () => {
    const res = await app.inject({ method: "GET", url: "/api/social/feed?limit=10" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { posts: Array<{ platform: string }> };
    assert.ok(body.posts.length > 0);
  });

  it("draft → publish completes; idempotent publish 409s", async () => {
    const drafted = await app.inject({
      method: "POST",
      url: "/api/social/drafts",
      payload: { platform: "x", body: "shipping waz today" },
    });
    assert.equal(drafted.statusCode, 200);
    const draftBody = drafted.json() as {
      draft: { id: string; platform: string };
      auditId: string;
    };
    assert.ok(draftBody.auditId);
    assert.equal(draftBody.draft.platform, "x");

    const published = await app.inject({
      method: "POST",
      url: "/api/social/publish",
      payload: { draftId: draftBody.draft.id },
    });
    assert.equal(published.statusCode, 200);
    const pubBody = published.json() as {
      state: string;
      providerPostId: string | null;
    };
    assert.equal(pubBody.state, "published");
    assert.ok(pubBody.providerPostId);

    const repeat = await app.inject({
      method: "POST",
      url: "/api/social/publish",
      payload: { draftId: draftBody.draft.id },
    });
    assert.equal(repeat.statusCode, 409);
  });

  it("rejects draft body over the 5000-char hard cap", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/social/drafts",
      payload: { platform: "x", body: "x".repeat(5001) },
    });
    assert.equal(res.statusCode, 400);
  });
});
