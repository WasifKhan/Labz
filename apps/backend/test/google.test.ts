import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { GoogleOAuthClient, InMemoryTokenStore } from "../src/providers/google/index.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { GoogleService } from "../src/services/google/index.js";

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
      greenhouseBoards: [],
      leverCompanies: [],
      ashbyOrgs: [],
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

const WASIF_EMAIL = "wasif.k1112@gmail.com";

function googleConfiguredConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return baseConfig({
    google: {
      configured: true,
      clientId: "test-client-id.apps.googleusercontent.com",
      clientSecret: "test-secret",
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: join(freshTokenDir(), "tokens.json"),
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    applicant: {
      ...baseConfig().applicant,
      firstName: "Wasif",
      lastName: "K",
      email: WASIF_EMAIL,
    },
    auth: {
      configured: true,
      loginClientId: "test-login-client.apps.googleusercontent.com",
      loginClientSecret: "test-login-secret",
      loginCallbackUrl: "http://localhost:4000/api/auth/google/callback",
      postLoginRedirect: "http://localhost:5173/",
      postLoginFailureRedirect: "http://localhost:5173/access-denied",
      loginPageUrl: "http://localhost:5173/login",
      allowedEmail: WASIF_EMAIL,
      sessionSecret: "a".repeat(48),
      cookieName: "waz_session",
      cookieDomain: null,
      cookieSecure: false,
      cookieSameSite: "lax",
      sessionTtlSeconds: 3600,
      appOrigin: "http://localhost:5173",
      allowedOrigins: [],
      devBypass: false,
    },
    ...overrides,
  });
}

function fullGoogleScopeString(): string {
  return [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/calendar",
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/documents",
    "https://www.googleapis.com/auth/contacts",
  ].join(" ");
}

function mockFetch(
  impl: (url: string, init: RequestInit | undefined) => Response,
): typeof fetch {
  return ((url: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(impl(String(url), init))) as unknown as typeof fetch;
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
    // ADR-0009 §1 lifts the readonly slice to gmail.modify / calendar / drive
    // / documents / contacts. The status surface now advertises that set.
    assert.ok(
      body.requestedScopes.includes("https://www.googleapis.com/auth/gmail.modify"),
      "requestedScopes must include gmail.modify per ADR-0009 §1",
    );
    assert.ok(
      body.requestedScopes.includes("https://www.googleapis.com/auth/calendar"),
      "requestedScopes must include auth/calendar per ADR-0009 §1",
    );
    assert.ok(
      body.requestedScopes.includes("https://www.googleapis.com/auth/drive"),
      "requestedScopes must include auth/drive per ADR-0009 §1",
    );
    assert.ok(
      body.requestedScopes.includes("https://www.googleapis.com/auth/documents"),
      "requestedScopes must include auth/documents per ADR-0009 §1",
    );
    assert.ok(
      body.requestedScopes.includes("https://www.googleapis.com/auth/contacts"),
      "requestedScopes must include auth/contacts per ADR-0009 §1",
    );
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

  it("generates a Google consent URL containing the ADR-0009 §1 scopes and a state nonce", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/auth/url" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { url: string; state: string; scopes: string[] };
    assert.ok(body.url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
    assert.ok(body.url.includes("client_id=test-client-id"));
    // ADR-0009 §1: gmail.modify replaces gmail.readonly in the consent set.
    assert.ok(
      body.url.includes("scope=") && body.url.includes("gmail.modify"),
      "consent URL must request gmail.modify (ADR-0009 §1)",
    );
    assert.ok(body.url.includes(`state=${encodeURIComponent(body.state)}`));
    assert.ok(body.url.includes("access_type=offline"));
    // ADR-0009 §1 requests six scopes; identity is three of them.
    assert.ok(
      body.scopes.length >= 6,
      `expected at least 6 scopes in the consent URL (ADR-0009 §1); got ${body.scopes.length}`,
    );
    assert.ok(body.scopes.includes("https://www.googleapis.com/auth/calendar"));
    assert.ok(body.scopes.includes("https://www.googleapis.com/auth/drive"));
    assert.ok(body.scopes.includes("https://www.googleapis.com/auth/documents"));
    assert.ok(body.scopes.includes("https://www.googleapis.com/auth/contacts"));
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

describe("Google API OAuth account restriction", () => {
  it("clears stored API tokens when the connected Google identity is not Wasif", async () => {
    const store = new InMemoryTokenStore();
    await store.save({
      accessToken: "access-token",
      refreshToken: "refresh-token",
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: fullGoogleScopeString(),
      tokenType: "Bearer",
      savedAt: Date.now(),
      bootstrappedFromEnv: false,
    });
    const oauth = {
      getAccessToken: async () => store.load(),
      fetchIdentity: async () => ({
        email: "other.account@example.invalid",
        displayName: "Other Account",
      }),
    } as unknown as GoogleOAuthClient;
    const audit = new InMemoryAuditLog(50);
    const approvals = new InMemoryApprovalsService(60, audit);
    const svc = new GoogleService(googleConfiguredConfig(), audit, approvals, {
      tokenStore: store,
      oauth,
    });

    const status = await svc.status();

    assert.equal(status.state, "error");
    assert.match(status.reason, /only accepts wasif\.k1112@gmail\.com/i);
    assert.equal(await store.load(), null, "wrong-account API tokens must be cleared");
    const entries = audit.list({ limit: 20 }).entries;
    assert.ok(
      entries.some(
        (e) =>
          e.actionClass === "google.oauth.revoked-local" &&
          (e.detail as { reason?: string } | null)?.reason === "account_mismatch",
      ),
      "account mismatch must be audit logged",
    );
  });

  it("rejects OAuth callbacks for any Google API account other than Wasif", async () => {
    const store = new InMemoryTokenStore();
    const oauth = new GoogleOAuthClient(
      {
        clientId: "test-client-id.apps.googleusercontent.com",
        clientSecret: "test-secret",
        redirectUri: "http://localhost:4000/api/google/auth/callback",
      },
      store,
      mockFetch((url) => {
        if (url === "https://oauth2.googleapis.com/token") {
          return new Response(
            JSON.stringify({
              access_token: "access-token",
              refresh_token: "refresh-token",
              expires_in: 3600,
              scope: fullGoogleScopeString(),
              token_type: "Bearer",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
          return new Response(
            JSON.stringify({
              email: "other.account@example.invalid",
              name: "Other Account",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
    const audit = new InMemoryAuditLog(50);
    const approvals = new InMemoryApprovalsService(60, audit);
    const svc = new GoogleService(googleConfiguredConfig(), audit, approvals, {
      tokenStore: store,
      oauth,
    });
    const auth = svc.createAuthorizationUrl();

    const result = await svc.handleCallback("authorization-code", auth.state, undefined);

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /only accepts wasif\.k1112@gmail\.com/i);
    }
    assert.equal(await store.load(), null, "callback must not leave wrong-account tokens stored");
  });
});
