import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * Google integration smoke tests (ADR-0004).
 *
 * Hard rule for this suite: no live Google API call. The tests
 * exercise three states:
 *   - Not configured (no client id / secret in env).
 *   - Configured but disconnected (no token file present).
 *   - Configured and OAuth URL generation.
 *
 * The "connected" state path — actually fetching Gmail / Calendar /
 * Drive data — requires mocking the OAuth client + surface fetches,
 * which is exercised via the connector unit tests below the route
 * suite.
 */

function freshTokenDir(): string {
  return mkdtempSync(join(tmpdir(), "waz-google-"));
}

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null },
    llm: {
      openaiConfigured: false,
      openaiApiKey: null,
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
    },
    google: {
      configured: false,
      clientId: null,
      clientSecret: null,
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: join(freshTokenDir(), "google-tokens.json"),
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    audit: { bufferSize: 100 },
    approvals: { defaultTtlSeconds: 60 },
    jobs: {
      liveFetch: false,
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      timeoutMs: 5_000,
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
      resumeNameHint: "resume",
    },
    ...overrides,
  };
}

describe("Google integration — not configured", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = freshTokenDir();
    app = await buildServer({
      config: baseConfig({
        google: {
          configured: false,
          clientId: null,
          clientSecret: null,
          redirectUri: "http://localhost:4000/api/google/auth/callback",
          bootstrapRefreshToken: null,
          tokenPath: join(dir, "tokens.json"),
          successRedirectUrl: "http://localhost:5173/?google=connected",
          failureRedirectUrl: "http://localhost:5173/?google=error",
        },
      }),
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports state=not-configured at /api/google/status", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/status" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string; identity: unknown; requestedScopes: string[] };
    assert.equal(body.state, "not-configured");
    assert.equal(body.identity, null);
    assert.ok(body.requestedScopes.includes("https://www.googleapis.com/auth/gmail.readonly"));
  });

  it("returns 503 when asked for the auth URL", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/auth/url" });
    assert.equal(res.statusCode, 503);
    const body = res.json() as { error: { code: string } };
    assert.equal(body.error.code, "service_unavailable");
  });

  it("returns disconnected envelopes on every snippet endpoint", async () => {
    for (const url of [
      "/api/google/gmail/recent",
      "/api/google/calendar/upcoming",
      "/api/google/drive/recent",
    ]) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 200, `expected 200 from ${url}`);
      const body = res.json() as { state: string };
      assert.equal(body.state, "disconnected", `${url} should report disconnected`);
    }
  });

  it("lists google as not-configured in /api/integrations", async () => {
    const res = await app.inject({ method: "GET", url: "/api/integrations" });
    const body = res.json() as {
      integrations: Array<{ id: string; status: string; authorizingAdr: string | null }>;
    };
    const google = body.integrations.find((i) => i.id === "google");
    assert.ok(google);
    assert.equal(google?.status, "not-configured");
  });
});

describe("Google integration — configured, disconnected", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = freshTokenDir();
    app = await buildServer({
      config: baseConfig({
        google: {
          configured: true,
          clientId: "test-client-id.apps.googleusercontent.com",
          clientSecret: "test-secret",
          redirectUri: "http://localhost:4000/api/google/auth/callback",
          bootstrapRefreshToken: null,
          tokenPath: join(dir, "tokens.json"),
          successRedirectUrl: "http://localhost:5173/?google=connected",
          failureRedirectUrl: "http://localhost:5173/?google=error",
        },
      }),
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports state=disconnected with a clear reason", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/status" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string; reason: string; identity: unknown };
    assert.equal(body.state, "disconnected");
    assert.ok(body.reason.length > 0);
    assert.equal(body.identity, null);
  });

  it("generates a Google consent URL containing the requested scopes and a state nonce", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/auth/url" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { url: string; state: string; scopes: string[] };
    assert.ok(body.url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
    assert.ok(body.url.includes("client_id=test-client-id"));
    assert.ok(body.url.includes("scope=") && body.url.includes("gmail.readonly"));
    assert.ok(body.url.includes(`state=${encodeURIComponent(body.state)}`));
    assert.ok(body.url.includes("access_type=offline"));
    assert.ok(body.scopes.length >= 4);
  });

  it("auth/callback with an unknown state reports an error (JSON mode)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/auth/callback?code=fake&state=does-not-exist",
      headers: { accept: "application/json" },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { ok: boolean; reason: string };
    assert.equal(body.ok, false);
    assert.match(body.reason, /state/i);
  });

  it("auth/callback with upstream error redirects to the failure URL", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/auth/callback?error=access_denied",
    });
    assert.equal(res.statusCode, 302);
    const loc = res.headers.location as string | undefined;
    assert.ok(loc?.startsWith("http://localhost:5173/?google=error"));
    assert.match(loc!, /reason=/);
  });

  it("snippet endpoints still return disconnected without tokens", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/gmail/recent" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string; reason: string };
    assert.equal(body.state, "disconnected");
    assert.match(body.reason, /not connected|consent/i);
  });

  it("disconnect is a no-op when no tokens exist but still audits", async () => {
    const res = await app.inject({ method: "POST", url: "/api/google/disconnect" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string; auditId: string; revokedUpstream: boolean };
    assert.equal(body.state, "disconnected");
    assert.ok(body.auditId);
    assert.equal(body.revokedUpstream, false);
  });

  it("lists google as authorized in /api/integrations (configured ⇒ ADR-0004)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/integrations" });
    const body = res.json() as {
      integrations: Array<{ id: string; status: string; authorizingAdr: string | null }>;
    };
    const google = body.integrations.find((i) => i.id === "google");
    assert.equal(google?.status, "authorized");
    assert.equal(google?.authorizingAdr, "ADR-0004");
  });
});
