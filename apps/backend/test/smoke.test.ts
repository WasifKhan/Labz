import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * Smoke tests for the backend foundation slice.
 *
 * These tests boot Fastify in-process via `app.inject()` so:
 *   - No real port is bound.
 *   - No real OpenAI call is made (the test config has no API key).
 *   - Each suite gets a fresh server (and a fresh in-memory audit log
 *     / approvals queue), so tests don't leak state into each other.
 */

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      promptProvider: "openai",
      voiceProvider: "server",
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
      ttsProvider: "openai",
      elevenLabsApiKey: null,
      elevenLabsModel: "eleven_multilingual_v2",
      elevenLabsVoiceId: "nPczCjzI2devNBz1zQrb",
      elevenLabsTimeoutMs: 5_000,
      elevenLabsStability: 0.4,
      elevenLabsSimilarityBoost: 0.8,
      elevenLabsStyle: 0.3,
      elevenLabsSpeakerBoost: true,
    },
    google: {
      configured: false,
      clientId: null,
      clientSecret: null,
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: "/tmp/labz-test-google-tokens.json",
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
      attachmentsLive: false,
    },
    audit: { bufferSize: 50 },
    approvals: { defaultTtlSeconds: 60 },
    weather: {
      provider: "open-meteo",
      timeoutMs: 5_000,
      cacheTtlMs: 60_000,
      staleAfterMs: 300_000,
    },
    banking: {
      provider: "none",
      institutionName: "CIBC",
      accountFilter: null,
      recentWindowDays: 14,
      timeoutMs: 10_000,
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
    },
    phone: {
      provider: "none",
      ownerPhoneNumber: null,
      timeoutMs: 5_000,
      twilio: { configured: false, accountSid: null, authToken: null, fromNumber: null },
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
    memory: {
      conversationRetentionDays: 365,
      maxPromptRecords: 12,
      maxPromptHistoryMessages: 12,
      maxRecordChars: 4_000,
      defaultExtractionSalience: 40,
      maxSessionSummaryChars: 1_200,
      extractionEnabled: false,
      driveTruthObjectiveFolderId: null,
      driveTruthSubjectiveFolderId: null,
      driveDiaryFolderId: null,
      driveFileByteCap: 200_000,
      driveMaxFilesPerFolder: 50,
      embeddings: {
        enabled: false,
        model: "text-embedding-3-small",
        dim: 1536,
        batchSize: 32,
        timeoutMs: 10_000,
        cosineWeight: 0.5,
      },
      scheduler: {
        driveSyncIntervalMinutes: 0,
        driveSyncAtBoot: false,
        rollupIntervalMinutes: 0,
        sessionSummaryIntervalMinutes: 0,
        startupDelayMs: 0,
      },
      rollup: {
        windowDays: 14,
        minDistinctSessions: 3,
        maxMessagesScanned: 500,
        promotedSalience: 55,
        maxPromotedSalience: 80,
      },
      summary: {
        refreshEveryMessages: 5,
        maxMessagesScanned: 50,
      },
    },
    auth: {
      provider: "google",
      configured: false,
      loginClientId: null,
      loginClientSecret: null,
      loginCallbackUrl: "http://localhost:4000/api/auth/google/callback",
      postLoginRedirect: "http://localhost:5173/",
      postLoginFailureRedirect: "http://localhost:5173/login?err=auth",
      loginPageUrl: "http://localhost:5173/login",
      allowedEmail: null,
      sessionSecret: null,
      cookieName: "labz_session",
      cookieDomain: null,
      cookieSecure: false,
      cookieSameSite: "lax",
      sessionTtlSeconds: 7 * 24 * 60 * 60,
      appOrigin: null,
      allowedOrigins: [],
      devBypass: false,
    },
    ...overrides,
  };
}

async function freshServer(overrides: Partial<AppConfig> = {}): Promise<FastifyInstance> {
  const app = await buildServer({ config: testConfig(overrides) });
  await app.ready();
  return app;
}

describe("GET /health", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("returns ok with the expected contract shape", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Record<string, unknown>;
    assert.equal(body.status, "ok");
    assert.equal(body.service, "labz-backend");
    assert.equal(typeof body.uptimeSeconds, "number");
    assert.equal(typeof body.timestamp, "string");
  });
});

describe("GET /api/status", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("reports every required subsystem layer including personal", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      layers: Record<string, { status: string }>;
      authorizedIntegrations: string[];
      requiredIntegrationsReady: boolean;
      missingRequired: string[];
    };
    for (const layer of [
      "auth", "integrations", "orchestration", "persistence",
      "llm", "audit", "approvals", "personal",
    ]) {
      assert.ok(body.layers[layer], `missing layer ${layer}`);
    }
    assert.deepEqual(
      body.authorizedIntegrations,
      ["weather"],
      "public weather is a read-only authorized surface in test config",
    );
    assert.equal(
      body.requiredIntegrationsReady,
      false,
      "test config has no OpenAI key / no Google client → required integrations not ready",
    );
    assert.ok(
      body.missingRequired.includes("llm.openai"),
      "missing OpenAI key surfaces as missingRequired",
    );
    assert.equal(body.missingRequired.includes("google.identity"), false);
  });

  it("personal layer carries identity from configured applicant block", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      layers: {
        personal: {
          identityLoaded: boolean;
          displayName: string | null;
          primaryEmail: string | null;
          sources: Array<{ id: string; required: boolean; state: string }>;
        };
      };
    };
    const personal = body.layers.personal;
    assert.equal(personal.identityLoaded, true);
    assert.equal(personal.displayName, "Sample Applicant");
    assert.equal(personal.primaryEmail, "sample.applicant@example.invalid");
    const ids = personal.sources.map((s) => s.id).sort();
    assert.ok(ids.includes("identity"));
    assert.ok(ids.includes("google.gmail"));
    assert.ok(ids.includes("google.calendar"));
    assert.ok(ids.includes("google.drive"));
    assert.ok(ids.includes("llm.openai"));
  });

  it("identity-only config shows partial readiness", async () => {
    // Identity is loaded, but Google + OpenAI remain not-configured.
    const otherApp = await freshServer();
    try {
      const res = await otherApp.inject({ method: "GET", url: "/api/status" });
      const body = res.json() as {
        layers: { personal: { sources: Array<{ id: string; state: string }> } };
      };
      const identity = body.layers.personal.sources.find((s) => s.id === "identity");
      assert.ok(identity);
      assert.equal(identity?.state, "ready");
    } finally {
      await otherApp.close();
    }
  });
});

describe("GET /api/integrations", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("lists known integrations with their authorization state", async () => {
    const res = await app.inject({ method: "GET", url: "/api/integrations" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { integrations: Array<{ id: string; status: string }> };
    const ids = body.integrations.map((i) => i.id).sort();
    assert.deepEqual(ids, [
      "banking",
      "google",
      "health",
      "openai",
      "phone",
      "social",
      "weather",
    ]);
    const openai = body.integrations.find((i) => i.id === "openai");
    assert.equal(openai?.status, "not-configured", "OpenAI must read as not-configured without a key");
    const banking = body.integrations.find((i) => i.id === "banking");
    assert.equal(
      banking?.status,
      "not-configured",
      "banking must read as not-configured without BANKING_PROVIDER",
    );
  });
});

describe("POST /api/chat (no key)", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("returns 503 with the typed error envelope when OPENAI_API_KEY is missing", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/chat",
      payload: { prompt: "hello" },
    });
    assert.equal(res.statusCode, 503);
    const body = res.json() as { error: { code: string; requestId: string } };
    assert.equal(body.error.code, "service_unavailable");
    assert.ok(body.error.requestId, "requestId must be present");
  });

  it("returns 400 for an empty prompt", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/chat",
      payload: { prompt: "   " },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { error: { code: string } };
    assert.equal(body.error.code, "validation_error");
  });
});

describe("approvals + audit scaffolding", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("creates, lists, grants approval and produces audit entries", async () => {
    const approval = app.services.approvals.create({
      actionClass: "google.calendar.event.update",
      riskClass: "medium",
      reversibility: "reversible",
      intent: "Move the standup back 30 minutes.",
      target: "google.calendar:primary/event/abc123",
      payloadPreview: "start: 09:00 → 09:30",
    });
    assert.equal(approval.state, "pending");

    const pending = await app.inject({ method: "GET", url: "/api/approvals/pending" });
    assert.equal(pending.statusCode, 200);
    const pendingBody = pending.json() as { approvals: Array<{ id: string }> };
    assert.equal(pendingBody.approvals.length, 1);
    assert.equal(pendingBody.approvals[0]?.id, approval.id);

    const decide = await app.inject({
      method: "POST",
      url: `/api/approvals/${approval.id}/decision`,
      payload: { decision: "grant", reason: "ok" },
    });
    assert.equal(decide.statusCode, 200);
    const decideBody = decide.json() as { approval: { state: string }; auditId: string };
    assert.equal(decideBody.approval.state, "granted");
    assert.ok(decideBody.auditId);

    const audit = await app.inject({ method: "GET", url: "/api/audit" });
    assert.equal(audit.statusCode, 200);
    const auditBody = audit.json() as {
      entries: Array<{ actionClass: string; outcome: string }>;
      durable: boolean;
    };
    assert.equal(auditBody.durable, false, "foundation slice audit is in-memory only");
    const classes = auditBody.entries.map((e) => e.actionClass);
    assert.ok(classes.includes("labz.approvals.issued"));
    assert.ok(classes.includes("labz.approvals.granted"));
  });

  it("rejects an invalid decision body", async () => {
    const approval = app.services.approvals.create({
      actionClass: "google.calendar.event.update",
      riskClass: "medium",
      reversibility: "reversible",
      intent: "irrelevant",
      target: "google.calendar:primary/event/xyz",
      payloadPreview: "noop",
    });
    const res = await app.inject({
      method: "POST",
      url: `/api/approvals/${approval.id}/decision`,
      payload: { decision: "maybe" },
    });
    assert.equal(res.statusCode, 400);
  });

  it("404s on unknown approval id", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/approvals/does-not-exist/decision",
      payload: { decision: "grant" },
    });
    assert.equal(res.statusCode, 404);
  });
});

describe("unknown routes", () => {
  let app: FastifyInstance;
  before(async () => { app = await freshServer(); });
  after(async () => { await app.close(); });

  it("404s with the typed envelope", async () => {
    const res = await app.inject({ method: "GET", url: "/no-such-thing" });
    assert.equal(res.statusCode, 404);
    const body = res.json() as { error: { code: string; requestId: string } };
    assert.equal(body.error.code, "not_found");
    assert.ok(body.error.requestId);
  });
});
