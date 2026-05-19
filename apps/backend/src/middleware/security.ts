import type { FastifyInstance, FastifyRequest } from "fastify";

import type { AppConfig } from "../config.js";
import { GOOGLE_SCOPE_GMAIL_MODIFY } from "../providers/google/scopes.js";
import type { AuthService } from "../services/auth/index.js";
import type { SessionPayload } from "../services/auth/session.js";

/**
 * Production security baseline (ADR-0022).
 *
 *   1. Hardened response headers — HSTS, CSP frame-ancestors,
 *      X-Content-Type-Options, Referrer-Policy, Permissions-Policy.
 *   2. The application-session gate. Anything not in PUBLIC_PATHS
 *      requires a valid `labz_session` cookie. Unauthenticated
 *      requests return 401 with a typed envelope so the SPA can
 *      redirect to /login.
 *
 * Decoration:
 *   - `req.principal` exposes the verified session payload to
 *     downstream route handlers. Currently informational (the
 *     downstream services still trust the existing single-principal
 *     model); adding richer multi-principal logic would extend this.
 */

const PUBLIC_PATHS = new Set<string>([
  "/health",
  "/ready",
  "/api/auth/session",
  "/api/auth/login",
  "/api/auth/google/callback",
  "/api/auth/logout",
]);

declare module "fastify" {
  interface FastifyRequest {
    principal?: SessionPayload | { email: string; sub: "labeeb"; bypass: true };
  }
}

export interface SecurityOptions {
  config: AppConfig;
  auth: AuthService;
}

export async function registerSecurityHooks(
  app: FastifyInstance,
  opts: SecurityOptions,
): Promise<void> {
  const { config, auth } = opts;
  const isProd = config.nodeEnv === "production";

  // ---- Response headers ----
  app.addHook("onSend", async (req, reply, payload) => {
    // Cheap, idempotent, applied to every response.
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "permissions-policy",
      "geolocation=(), microphone=(), camera=(), payment=(), usb=()",
    );
    // The backend is JSON-only. A strict CSP `frame-ancestors`
    // directive prevents any embedding even if the frontend layer
    // forgets to.
    reply.header(
      "content-security-policy",
      "default-src 'none'; frame-ancestors 'none'",
    );
    if (isProd) {
      reply.header(
        "strict-transport-security",
        "max-age=63072000; includeSubDomains; preload",
      );
    }
    return payload;
  });

  // ---- Auth gate (runs BEFORE route handlers) ----
  app.addHook("onRequest", async (req, reply) => {
    // Allow CORS preflights through without auth — the browser sends
    // them before any cookie is attached.
    if (req.method === "OPTIONS") return;

    const url = stripQuery(req.url);
    if (PUBLIC_PATHS.has(url)) return;

    if (isLocalDevelopmentRequest(req, config)) {
      req.principal = {
        sub: "labeeb",
        email: localBypassEmail(config),
        bypass: true,
      };
      return;
    }

    if (config.auth?.devBypass) {
      // Dev bypass: refuse in production (boot check should already
      // have failed, but defence in depth).
      if (isProd) {
        return reply.code(503).send({
          error: {
            code: "service_unavailable",
            message: "Dev auth bypass cannot run in production",
            requestId: req.id,
          },
        });
      }
      req.principal = {
        sub: "labeeb",
        email: localBypassEmail(config),
        bypass: true,
      };
      return;
    }

    // In dev with auth not configured, allow through with a warning.
    // (matches the previous local-only ergonomics, while still
    // refusing to start in production with auth unconfigured.)
    if (!auth.configured && !isProd) {
      req.log.warn(
        "auth not configured (development) — gate open. Configure AUTH_* env vars to enable.",
      );
      req.principal = {
        sub: "labeeb",
        email: localBypassEmail(config),
        bypass: true,
      };
      return;
    }

    const session = auth.verifyRequestSession(req.headers.cookie);
    if (!session) {
      auth.recordGateRejection("no_session", req.ip, url, req.method);
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Authentication required",
          requestId: req.id,
        },
      });
    }
    req.principal = session;
  });
}

function stripQuery(url: string): string {
  const q = url.indexOf("?");
  return q < 0 ? url : url.slice(0, q);
}

export function localBypassEmail(config: AppConfig): string {
  return config.auth?.allowedEmail ?? "labeeb.k1112@gmail.com";
}

export function isLocalDevelopmentRequest(
  req: Pick<FastifyRequest, "headers">,
  config: AppConfig,
): boolean {
  if (config.nodeEnv !== "development") return false;
  return requestHostCandidates(req.headers).some(isLoopbackHost);
}

function requestHostCandidates(
  headers: Record<string, string | string[] | undefined>,
): string[] {
  const out: string[] = [];
  for (const name of ["origin", "referer", "x-forwarded-host", "host"]) {
    const value = firstHeader(headers[name]);
    if (!value) continue;
    const host = hostFromHeader(value);
    if (host) out.push(host);
  }
  return out;
}

function firstHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function hostFromHeader(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!trimmed.includes("://")) {
    try {
      return new URL(`http://${trimmed}`).hostname;
    } catch {
      return null;
    }
  }
  try {
    return new URL(trimmed).hostname;
  } catch {
    return null;
  }
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

/**
 * ADR-0030 §9.1 — refuse to boot with `LABZ_GMAIL_ATTACHMENTS_LIVE=true`
 * on a misconfigured system. The check is conservative: when the
 * feature flag is off we never refuse to start.
 *
 *   (a) The persisted Google OAuth token must grant `gmail.modify`.
 *       Without it, every send attempt would 403 anyway.
 *   (b) The audit-log sink must be healthy at boot — ADR-0030 expands
 *       the audit shape and a non-functional sink at start would
 *       silently lose stage / send rows.
 *   (c) Node's max-old-space-size must be ≥ 512 MB. A 100 MB live
 *       attachment cap + multipart base64 expansion can spike memory
 *       above smaller heaps; the boot floor is a documented safety
 *       margin (ADR-0030 §4 "Node heap floor").
 *
 * `currentScopes` and `auditHealthy` are dependencies the boot caller
 * resolves before this runs — kept out of the function so `config.ts`
 * stays free of the audit-log and token-store imports.
 */
export function assertGmailAttachmentInvariants(
  config: AppConfig,
  deps: {
    currentScopes: string[] | null;
    auditHealthy: boolean;
  },
): void {
  if (!config.google.attachmentsLive) return;
  const errors: string[] = [];

  const scopes = deps.currentScopes ?? [];
  if (deps.currentScopes !== null && !scopes.includes(GOOGLE_SCOPE_GMAIL_MODIFY)) {
    errors.push(
      `Stored Google token does not grant ${GOOGLE_SCOPE_GMAIL_MODIFY}; re-run consent before enabling LABZ_GMAIL_ATTACHMENTS_LIVE.`,
    );
  }
  if (!deps.auditHealthy) {
    errors.push("Audit-log sink is not healthy; refusing to enable attachments until it is.");
  }

  const heapBytes = nodeMaxOldSpaceBytes();
  if (heapBytes !== null && heapBytes < 512 * 1024 * 1024) {
    errors.push(
      `Node --max-old-space-size is ${Math.round(heapBytes / (1024 * 1024))} MB; ADR-0030 §4 requires >= 512 MB when LABZ_GMAIL_ATTACHMENTS_LIVE=true.`,
    );
  }

  if (errors.length > 0) {
    throw new Error(
      `Refused to start with LABZ_GMAIL_ATTACHMENTS_LIVE=true:\n  - ${errors.join("\n  - ")}`,
    );
  }
}

function nodeMaxOldSpaceBytes(): number | null {
  const opts = process.env.NODE_OPTIONS ?? "";
  const explicit = process.execArgv.find((a) => a.startsWith("--max-old-space-size"));
  const fromArgv = explicit ? extractMaxOldSpaceMb(explicit) : null;
  const fromEnv = extractMaxOldSpaceMb(opts);
  const mb = fromArgv ?? fromEnv;
  if (mb === null) {
    // Default V8 heap on a 64-bit host is well above 512 MB; absence of
    // the explicit flag is not a failure.
    return null;
  }
  return mb * 1024 * 1024;
}

function extractMaxOldSpaceMb(value: string): number | null {
  const m = value.match(/--max-old-space-size[= ](\d+)/);
  if (!m || !m[1]) return null;
  const v = Number.parseInt(m[1], 10);
  return Number.isFinite(v) ? v : null;
}

/**
 * Boot-time check called by `buildServer`. Refuses to start with an
 * unsafe production configuration. The error message is loud and
 * specific so the operator can fix the missing env vars without
 * having to read a stack trace.
 */
export function assertProductionAuthInvariants(config: AppConfig): void {
  if (config.nodeEnv !== "production") return;
  const a = config.auth;
  const errors: string[] = [];
  if (!a) {
    throw new Error(
      "Production deploy refused: no `auth` config. Set AUTH_PROVIDER=google, AUTH_GOOGLE_CLIENT_ID, AUTH_GOOGLE_CLIENT_SECRET, AUTH_SESSION_SECRET, LABZ_ALLOWED_EMAIL.",
    );
  }
  if ((a.provider ?? "google") !== "google") {
    errors.push("AUTH_PROVIDER=google is required in production.");
  }
  if (a.devBypass) {
    errors.push(
      "LABZ_ENABLE_DEV_AUTH_BYPASS=true is refused in production — unset it.",
    );
  }
  if (!a.loginClientId) errors.push("AUTH_GOOGLE_CLIENT_ID is required.");
  if (!a.loginClientSecret) errors.push("AUTH_GOOGLE_CLIENT_SECRET is required.");
  if (!a.sessionSecret || a.sessionSecret.length < 32) {
    errors.push("AUTH_SESSION_SECRET must be at least 32 characters.");
  }
  if (!a.allowedEmail) errors.push("LABZ_ALLOWED_EMAIL is required.");
  if (!a.appOrigin && a.allowedOrigins.length === 0) {
    errors.push(
      "LABZ_APP_ORIGIN (or LABZ_ALLOWED_ORIGINS) is required so CORS + cookie redirects can validate the frontend origin.",
    );
  }
  if (!a.cookieSecure) {
    errors.push(
      "AUTH_COOKIE_SECURE must be true in production (set to true or omit it).",
    );
  }
  if (errors.length > 0) {
    throw new Error(`Production deploy refused:\n  - ${errors.join("\n  - ")}`);
  }
}
