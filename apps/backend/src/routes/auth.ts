import type { FastifyInstance, FastifyRequest } from "fastify";
import type {
  AuthLoginUrlResponse,
  AuthLogoutResponse,
  AuthSessionResponse,
} from "@labz/contracts";

import type { AppConfig } from "../config.js";
import { RateLimitedError, ServiceUnavailableError } from "../errors.js";
import {
  isLocalDevelopmentRequest,
  localBypassEmail,
} from "../middleware/security.js";
import { buildCookie, clearedCookie } from "../services/auth/session.js";

/**
 * Application-sign-in routes (ADR-0022).
 *
 * Distinct from `routes/google.ts`, which handles the Google-API
 * OAuth (Gmail/Drive/Calendar). These four routes are the entire
 * login surface — there is no password flow, no signup, no magic
 * link, no demo, no guest mode.
 *
 * Public (NOT gated by the session middleware):
 *   GET  /api/auth/session              — current session status
 *   GET  /api/auth/login                — start Google OAuth
 *   GET  /api/auth/google/callback      — finish Google OAuth
 *   POST /api/auth/logout               — clear session cookie
 *
 * All four are rate-limited per remote IP. Successful and rejected
 * attempts are audit-logged.
 */
export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  const cfg = app.appConfig;
  const auth = app.services.auth;
  const stateCookieName = `${cfg.auth?.cookieName ?? "labz_session"}_state`;
  const sameSite = (() => {
    const v = cfg.auth?.cookieSameSite ?? "lax";
    if (v === "strict") return "Strict" as const;
    if (v === "none") return "None" as const;
    return "Lax" as const;
  })();

  app.get<{ Reply: AuthSessionResponse }>("/api/auth/session", async (req, reply) => {
    const limit = auth.rateLimit("sensitive", req.ip);
    if (!limit.ok) {
      auth.recordRateLimit("sensitive", req.ip, req.url);
      reply.code(429).header("retry-after", Math.ceil(limit.resetMs / 1000));
      return makeUnauthSession(cfg) as AuthSessionResponse;
    }
    const session = auth.verifyRequestSession(req.headers.cookie);
    if (!session) {
      if (shouldReportLocalDevelopmentSession(req, cfg, auth.configured)) {
        return makeLocalDevelopmentSession(cfg);
      }
      return makeUnauthSession(cfg);
    }
    return {
      authenticated: true,
      email: session.email,
      name: session.name ?? null,
      expiresAt: session.exp,
      production: cfg.nodeEnv === "production",
      loginConfigured: auth.configured,
    };
  });

  app.get<{ Reply: AuthLoginUrlResponse }>("/api/auth/login", async (req, reply) => {
    const limit = auth.rateLimit("authLogin", req.ip);
    if (!limit.ok) {
      auth.recordRateLimit("authLogin", req.ip, req.url);
      reply.header("retry-after", Math.ceil(limit.resetMs / 1000));
      throw new RateLimitedError("Rate limit exceeded — try again shortly");
    }
    if (!auth.configured) {
      throw new ServiceUnavailableError(
        "Login is not configured on this deployment. " +
          "Operator must set AUTH_GOOGLE_CLIENT_ID, AUTH_GOOGLE_CLIENT_SECRET, AUTH_SESSION_SECRET, and LABZ_ALLOWED_EMAIL.",
      );
    }
    const { url, state, expiresInSeconds } = auth.startLogin(req.ip);
    reply.header(
      "set-cookie",
      buildCookie({
        name: stateCookieName,
        value: state,
        maxAgeSeconds: expiresInSeconds,
        domain: cfg.auth?.cookieDomain ?? null,
        path: "/",
        secure: cfg.auth?.cookieSecure ?? false,
        httpOnly: true,
        sameSite,
      }),
    );
    return { url, state, expiresInSeconds };
  });

  // `Querystring` shape needs to be loose because Google may send
  // either `code+state` (success) or `error+state` (user cancelled).
  app.get<{
    Querystring: { code?: string; state?: string; error?: string };
  }>("/api/auth/google/callback", async (req, reply) => {
    const limit = auth.rateLimit("authCallback", req.ip);
    if (!limit.ok) {
      auth.recordRateLimit("authCallback", req.ip, req.url);
      reply.code(429).header("retry-after", Math.ceil(limit.resetMs / 1000));
      reply.redirect(failureUrl(cfg, "rate_limited"));
      return;
    }
    if (req.query.error || !req.query.code || !req.query.state) {
      reply.header("set-cookie", clearStateCookie());
      reply.redirect(failureUrl(cfg, req.query.error ?? "missing_params"));
      return;
    }
    const cookies = parseCookies(req);
    const expectedState = cookies[stateCookieName] ?? null;
    const result = await auth.completeLogin({
      state: req.query.state,
      code: req.query.code,
      clientIp: req.ip,
      expectedState,
    });
    if (!result.ok) {
      // Drop the state cookie so a refresh of the failure page
      // doesn't replay against a partially-consumed nonce.
      reply.header("set-cookie", clearStateCookie());
      reply.redirect(failureUrl(cfg, result.reason));
      return;
    }
    reply.header("set-cookie", [clearStateCookie(), result.cookie]);
    reply.redirect(cfg.auth?.postLoginRedirect ?? "/");
  });

  app.post<{ Reply: AuthLogoutResponse }>("/api/auth/logout", async (req, reply) => {
    const session = auth.verifyRequestSession(req.headers.cookie);
    auth.recordLogout(req.ip, session?.email ?? null);
    reply.header("set-cookie", auth.buildLogoutCookie());
    return { ok: true };
  });

  function clearStateCookie(): string {
    return clearedCookie({
      name: stateCookieName,
      domain: cfg.auth?.cookieDomain ?? null,
      path: "/",
      secure: cfg.auth?.cookieSecure ?? false,
      httpOnly: true,
      sameSite,
    });
  }
}

function makeUnauthSession(cfg: { nodeEnv: string }): AuthSessionResponse {
  return {
    authenticated: false,
    email: null,
    name: null,
    expiresAt: null,
    production: cfg.nodeEnv === "production",
    loginConfigured: false,
  };
}

function makeLocalDevelopmentSession(cfg: AppConfig): AuthSessionResponse {
  return {
    authenticated: true,
    email: localBypassEmail(cfg),
    name: "Labeeb",
    expiresAt: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
    production: false,
    loginConfigured: Boolean(cfg.auth?.configured),
  };
}

function shouldReportLocalDevelopmentSession(
  req: FastifyRequest,
  cfg: AppConfig,
  authConfigured: boolean,
): boolean {
  if (isLocalDevelopmentRequest(req, cfg)) return true;
  return cfg.nodeEnv === "development" && !authConfigured;
}

function parseCookies(req: FastifyRequest): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k || k in out) continue;
    out[k] = v;
  }
  return out;
}

function failureUrl(
  cfg: { auth?: { postLoginFailureRedirect?: string } },
  reason: string,
): string {
  const base = cfg.auth?.postLoginFailureRedirect ?? "/access-denied";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}reason=${encodeURIComponent(reason)}`;
}
