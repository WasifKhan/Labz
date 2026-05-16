import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import {
  buildCookie,
  newSession,
  signSession,
} from "../src/services/auth/session.js";
import {
  decodeIdTokenClaims,
  emailMatchesAllowlist,
  LoginOAuthClient,
} from "../src/services/auth/login-oauth.js";
import {
  signSession as signSession2,
  verifySession,
} from "../src/services/auth/session.js";

const SESSION_SECRET = "a".repeat(48);
const ALLOWED = "wasif.k1112@gmail.com";

function authConfig(
  overrides: Partial<AppConfig["auth"]> = {},
): AppConfig["auth"] {
  return {
    configured: true,
    loginClientId: "test-client.apps.googleusercontent.com",
    loginClientSecret: "test-secret",
    loginCallbackUrl: "http://localhost:4000/api/auth/google/callback",
    postLoginRedirect: "http://localhost:5173/",
    postLoginFailureRedirect: "http://localhost:5173/access-denied",
    loginPageUrl: "http://localhost:5173/login",
    allowedEmail: ALLOWED,
    sessionSecret: SESSION_SECRET,
    cookieName: "waz_session",
    cookieDomain: null,
    cookieSecure: false,
    cookieSameSite: "lax",
    sessionTtlSeconds: 3600,
    appOrigin: "http://localhost:5173",
    allowedOrigins: [],
    devBypass: false,
    ...overrides,
  };
}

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
    audit: { bufferSize: 50 },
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
    } as unknown as AppConfig["jobs"],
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
    auth: authConfig(),
    ...overrides,
  } as AppConfig;
}

async function freshServer(
  overrides: Partial<AppConfig> = {},
): Promise<FastifyInstance> {
  const app = await buildServer({ config: testConfig(overrides) });
  await app.ready();
  return app;
}

function sessionCookieHeader(email = ALLOWED, ttl = 3600): string {
  const session = newSession(email, "Wasif", ttl);
  const token = signSession(SESSION_SECRET, session);
  return buildCookie({
    name: "waz_session",
    value: token,
    maxAgeSeconds: ttl,
    path: "/",
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
  });
}

describe("session cookie helpers", () => {
  it("round-trips a valid payload", () => {
    const session = newSession("Foo@Example.com", "Foo", 60);
    const token = signSession2(SESSION_SECRET, session);
    const result = verifySession(SESSION_SECRET, token);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.payload.email, "foo@example.com");
      assert.equal(result.payload.name, "Foo");
    }
  });

  it("rejects a tampered signature", () => {
    const session = newSession("a@b.com", undefined, 60);
    const token = signSession2(SESSION_SECRET, session);
    const tampered = token.slice(0, -3) + "AAA";
    const result = verifySession(SESSION_SECRET, tampered);
    assert.equal(result.ok, false);
  });

  it("rejects an expired token", () => {
    const session = newSession("a@b.com", undefined, 60);
    session.exp = Math.floor(Date.now() / 1000) - 600;
    const token = signSession2(SESSION_SECRET, session);
    const result = verifySession(SESSION_SECRET, token);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "expired");
  });

  it("refuses to sign with a short secret", () => {
    assert.throws(() => signSession2("short", newSession("a@b.com", undefined, 60)));
  });
});

describe("email allowlist", () => {
  it("matches case-insensitively after trim", () => {
    assert.equal(emailMatchesAllowlist("WASIF.K1112@gmail.com", ALLOWED), true);
    assert.equal(emailMatchesAllowlist("  wasif.k1112@gmail.com  ", ALLOWED), true);
  });

  it("rejects other addresses", () => {
    assert.equal(emailMatchesAllowlist("wasif@example.com", ALLOWED), false);
    assert.equal(emailMatchesAllowlist(null, ALLOWED), false);
    assert.equal(emailMatchesAllowlist(ALLOWED, null), false);
  });
});

describe("id_token decode", () => {
  it("decodes a base64url JWT payload without verifying the signature", () => {
    const payload = {
      sub: "1",
      email: "x@y.com",
      email_verified: true,
      aud: "client.apps.googleusercontent.com",
      iss: "https://accounts.google.com",
    };
    const seg = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const jwt = `${Buffer.from("{}").toString("base64url")}.${seg}.sig`;
    const claims = decodeIdTokenClaims(jwt);
    assert.equal(claims.email, "x@y.com");
    assert.equal(claims.email_verified, true);
  });
});

describe("auth gate (no session)", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer();
  });
  after(async () => {
    await app.close();
  });

  it("allows GET /health without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    assert.equal(res.statusCode, 200);
  });

  it("allows GET /api/auth/session without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/auth/session" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { authenticated: boolean };
    assert.equal(body.authenticated, false);
  });

  it("blocks GET /api/status with 401 when no session is presented", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    assert.equal(res.statusCode, 401);
    const body = res.json() as { error: { code: string } };
    assert.equal(body.error.code, "unauthorized");
  });

  it("blocks GET /api/google/status with 401 when no session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/google/status" });
    assert.equal(res.statusCode, 401);
  });

  it("sets security headers on every response", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    assert.ok(res.headers["permissions-policy"]);
    assert.ok(res.headers["content-security-policy"]);
  });
});

describe("auth gate (local development bypass)", () => {
  it("admits localhost development requests without a session", async () => {
    const app = await freshServer({ nodeEnv: "development" });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/status",
        headers: { referer: "http://localhost:5173/" },
      });
      assert.equal(res.statusCode, 200);
    } finally {
      await app.close();
    }
  });

  it("reports a synthetic local session to the SPA on localhost", async () => {
    const app = await freshServer({ nodeEnv: "development" });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/auth/session",
        headers: { referer: "http://127.0.0.1:5173/" },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        authenticated: boolean;
        email: string | null;
        expiresAt: number | null;
      };
      assert.equal(body.authenticated, true);
      assert.equal(body.email, ALLOWED);
      assert.equal(typeof body.expiresAt, "number");
    } finally {
      await app.close();
    }
  });

  it("reports a synthetic development session when auth is unconfigured even without browser headers", async () => {
    const app = await freshServer({
      nodeEnv: "development",
      auth: authConfig({
        configured: false,
        loginClientId: null,
        loginClientSecret: null,
      }),
    });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/auth/session",
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { authenticated: boolean; email: string | null };
      assert.equal(body.authenticated, true);
      assert.equal(body.email, ALLOWED);
    } finally {
      await app.close();
    }
  });

  it("recognizes a bare localhost host header as local development", async () => {
    const app = await freshServer({ nodeEnv: "development" });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/status",
        headers: { host: "localhost:5173" },
      });
      assert.equal(res.statusCode, 200);
    } finally {
      await app.close();
    }
  });

  it("keeps hosted-looking development requests gated", async () => {
    const app = await freshServer({ nodeEnv: "development" });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/status",
        headers: {
          host: "api.waz.ai",
          referer: "https://waz.ai/",
        },
      });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("never applies the localhost bypass in production", async () => {
    const app = await freshServer({
      nodeEnv: "production",
      auth: authConfig({
        appOrigin: "https://waz.ai",
        cookieSecure: true,
      }),
    });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/status",
        headers: { referer: "http://localhost:5173/" },
      });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });
});

describe("auth gate (valid session)", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer();
  });
  after(async () => {
    await app.close();
  });

  it("admits the allowed email's session to a protected route", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { cookie: sessionCookieHeader() },
    });
    assert.equal(res.statusCode, 200);
  });

  it("reports authenticated=true on /api/auth/session with a valid cookie", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/session",
      headers: { cookie: sessionCookieHeader() },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { authenticated: boolean; email: string };
    assert.equal(body.authenticated, true);
    assert.equal(body.email, ALLOWED);
  });

  it("rejects a session signed with the wrong secret", async () => {
    const session = newSession(ALLOWED, undefined, 600);
    const wrongToken = signSession("z".repeat(48), session);
    const cookie = buildCookie({
      name: "waz_session",
      value: wrongToken,
      path: "/",
      maxAgeSeconds: 600,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { cookie },
    });
    assert.equal(res.statusCode, 401);
  });
});

describe("login routes", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await freshServer();
  });
  after(async () => {
    await app.close();
  });

  it("GET /api/auth/login returns a Google consent URL + state cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/api/auth/login" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { url: string; state: string };
    assert.match(body.url, /accounts\.google\.com\/o\/oauth2\/v2\/auth/);
    assert.match(body.url, /response_type=code/);
    assert.match(body.url, /scope=openid\+email\+profile/);
    assert.ok(body.state);
    const setCookie = res.headers["set-cookie"];
    const cookieStr = Array.isArray(setCookie) ? setCookie.join(",") : String(setCookie ?? "");
    assert.match(cookieStr, /waz_session_state=/);
  });

  it("GET /api/auth/google/callback with no params redirects to the failure URL", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/google/callback",
    });
    assert.equal(res.statusCode, 302);
    assert.match(res.headers["location"] as string, /access-denied/);
  });

  it("POST /api/auth/logout clears the session cookie", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: sessionCookieHeader() },
    });
    assert.equal(res.statusCode, 200);
    const setCookie = res.headers["set-cookie"];
    const cookieStr = Array.isArray(setCookie) ? setCookie.join(",") : String(setCookie ?? "");
    assert.match(cookieStr, /waz_session=;/);
    assert.match(cookieStr, /Max-Age=0/);
  });

  it("GET /api/auth/login returns 503 when login OAuth is not configured", async () => {
    const otherApp = await freshServer({
      auth: authConfig({
        configured: false,
        loginClientId: null,
        loginClientSecret: null,
      }),
    });
    try {
      const res = await otherApp.inject({ method: "GET", url: "/api/auth/login" });
      assert.equal(res.statusCode, 503);
    } finally {
      await otherApp.close();
    }
  });
});

describe("LoginOAuthClient", () => {
  it("rejects a code-exchange that returns the wrong audience", async () => {
    const id_token = makeFakeIdToken({
      aud: "someone.else.apps.googleusercontent.com",
      iss: "https://accounts.google.com",
      email: ALLOWED,
      email_verified: true,
    });
    const fakeFetch = async () =>
      new Response(JSON.stringify({ id_token, access_token: "x", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const client = new LoginOAuthClient(
      {
        clientId: "expected-client.apps.googleusercontent.com",
        clientSecret: "s",
        redirectUri: "http://localhost:4000/api/auth/google/callback",
      },
      fakeFetch as unknown as typeof fetch,
    );
    await assert.rejects(() => client.exchangeCode("any-code"), /audience/);
  });

  it("rejects a code-exchange that returns an unverified email", async () => {
    const id_token = makeFakeIdToken({
      aud: "client.apps.googleusercontent.com",
      iss: "https://accounts.google.com",
      email: ALLOWED,
      email_verified: false,
    });
    const fakeFetch = async () =>
      new Response(JSON.stringify({ id_token, access_token: "x", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const client = new LoginOAuthClient(
      {
        clientId: "client.apps.googleusercontent.com",
        clientSecret: "s",
        redirectUri: "http://localhost:4000/api/auth/google/callback",
      },
      fakeFetch as unknown as typeof fetch,
    );
    await assert.rejects(() => client.exchangeCode("any-code"), /unverified/);
  });

  it("rejects a code-exchange that returns the wrong issuer", async () => {
    const id_token = makeFakeIdToken({
      aud: "client.apps.googleusercontent.com",
      iss: "https://evil.example.com",
      email: ALLOWED,
      email_verified: true,
    });
    const fakeFetch = async () =>
      new Response(JSON.stringify({ id_token, access_token: "x", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const client = new LoginOAuthClient(
      {
        clientId: "client.apps.googleusercontent.com",
        clientSecret: "s",
        redirectUri: "http://localhost:4000/api/auth/google/callback",
      },
      fakeFetch as unknown as typeof fetch,
    );
    await assert.rejects(() => client.exchangeCode("any-code"), /issuer/);
  });
});

describe("production invariants", () => {
  it("refuses to start with auth misconfigured", async () => {
    await assert.rejects(
      () =>
        buildServer({
          config: testConfig({
            nodeEnv: "production",
            auth: authConfig({
              configured: false,
              loginClientId: null,
            }),
          }),
        }),
      /Production deploy refused/,
    );
  });

  it("refuses to start with WAZ_ENABLE_DEV_AUTH_BYPASS=true in production", async () => {
    await assert.rejects(
      () =>
        buildServer({
          config: testConfig({
            nodeEnv: "production",
            auth: authConfig({ devBypass: true }),
          }),
        }),
      /WAZ_ENABLE_DEV_AUTH_BYPASS/,
    );
  });

  it("refuses to start with a short session secret in production", async () => {
    await assert.rejects(
      () =>
        buildServer({
          config: testConfig({
            nodeEnv: "production",
            auth: authConfig({ sessionSecret: "short" }),
          }),
        }),
      /SESSION_SECRET/,
    );
  });

  it("refuses to start with no allowed email in production", async () => {
    await assert.rejects(
      () =>
        buildServer({
          config: testConfig({
            nodeEnv: "production",
            auth: authConfig({ allowedEmail: null }),
          }),
        }),
      /WAZ_ALLOWED_EMAIL/,
    );
  });

  it("accepts a fully-configured production config", async () => {
    const app = await buildServer({
      config: testConfig({
        nodeEnv: "production",
        auth: authConfig({
          appOrigin: "https://example.com",
          cookieSecure: true,
        }),
      }),
    });
    try {
      const res = await app.inject({ method: "GET", url: "/health" });
      assert.equal(res.statusCode, 200);
      assert.equal(
        res.headers["strict-transport-security"],
        "max-age=63072000; includeSubDomains; preload",
      );
    } finally {
      await app.close();
    }
  });
});

describe("AuthService allowlist (live login completion)", () => {
  it("rejects a wrong-email login attempt", async () => {
    const app = await freshServer();
    try {
      const auth = app.services.auth;
      // Hand-craft a callback by completing a login with a state we
      // first reserve via startLogin, then drop the matched email
      // into a stubbed id_token.
      const { state } = auth.startLogin("127.0.0.1");
      // Replace the OAuth client's exchangeCode with a stub.
      const id_token = makeFakeIdToken({
        aud: "test-client.apps.googleusercontent.com",
        iss: "https://accounts.google.com",
        email: "someone.else@gmail.com",
        email_verified: true,
      });
      const oauth = (
        auth as unknown as { oauth: { exchangeCode: (code: string) => unknown } }
      ).oauth;
      const orig = oauth.exchangeCode.bind(oauth);
      oauth.exchangeCode = async () => ({
        idTokenClaims: decodeIdTokenClaims(id_token),
        rawIdToken: id_token,
      });
      try {
        const result = await auth.completeLogin({
          state,
          code: "ignored",
          clientIp: "127.0.0.1",
          expectedState: state,
        });
        assert.equal(result.ok, false);
        if (!result.ok) assert.equal(result.reason, "rejected_allowlist");
      } finally {
        oauth.exchangeCode = orig;
      }
    } finally {
      await app.close();
    }
  });

  it("admits the allowed email and issues a cookie", async () => {
    const app = await freshServer();
    try {
      const auth = app.services.auth;
      const { state } = auth.startLogin("127.0.0.1");
      const id_token = makeFakeIdToken({
        aud: "test-client.apps.googleusercontent.com",
        iss: "https://accounts.google.com",
        email: ALLOWED,
        email_verified: true,
        name: "Wasif",
      });
      const oauth = (
        auth as unknown as { oauth: { exchangeCode: (code: string) => unknown } }
      ).oauth;
      const orig = oauth.exchangeCode.bind(oauth);
      oauth.exchangeCode = async () => ({
        idTokenClaims: decodeIdTokenClaims(id_token),
        rawIdToken: id_token,
      });
      try {
        const result = await auth.completeLogin({
          state,
          code: "ignored",
          clientIp: "127.0.0.1",
          expectedState: state,
        });
        assert.equal(result.ok, true);
        if (result.ok) {
          assert.equal(result.session.email, ALLOWED);
          assert.match(result.cookie, /waz_session=/);
          assert.match(result.cookie, /HttpOnly/);
          assert.match(result.cookie, /SameSite=Lax/);
        }
      } finally {
        oauth.exchangeCode = orig;
      }
    } finally {
      await app.close();
    }
  });
});

// ---- helpers -----------------------------------------------------------

function makeFakeIdToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  // Signature is intentionally a placeholder — `decodeIdTokenClaims`
  // does not verify the signature (the channel is the signature).
  return `${header}.${body}.unverified`;
}
