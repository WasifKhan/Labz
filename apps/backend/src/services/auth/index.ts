import type { AppConfig } from "../../config.js";
import type { AuditLog } from "../audit.js";

import {
  LoginOAuthClient,
  LoginOAuthError,
  emailMatchesAllowlist,
  type IdTokenClaims,
} from "./login-oauth.js";
import {
  buildCookie,
  clearedCookie,
  newSession,
  parseCookieHeader,
  signSession,
  verifySession,
  type SessionPayload,
} from "./session.js";
import { DEFAULT_LIMITS, RateLimiter } from "./rate-limit.js";

export type { SessionPayload };
export {
  LoginOAuthClient,
  LoginOAuthError,
  emailMatchesAllowlist,
  buildCookie,
  clearedCookie,
  newSession,
  parseCookieHeader,
  signSession,
  verifySession,
  DEFAULT_LIMITS,
  RateLimiter,
};

export type AuthAttemptOutcome =
  | "started"
  | "succeeded"
  | "rejected_allowlist"
  | "rejected_email_unverified"
  | "rejected_state"
  | "rejected_provider_error"
  | "rejected_no_email";

/**
 * Thin orchestration façade. Keeps the route layer free of
 * Google-specific knowledge (the route just calls `startLogin`,
 * `completeLogin`, `verifyRequestSession`, `logout`) and centralises
 * audit-logging for every auth attempt.
 */
export class AuthService {
  private readonly oauth: LoginOAuthClient | null;
  private readonly limiter = new RateLimiter();

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
  ) {
    if (
      config.auth?.configured &&
      config.auth.loginClientId &&
      config.auth.loginClientSecret &&
      config.auth.loginCallbackUrl
    ) {
      this.oauth = new LoginOAuthClient({
        clientId: config.auth.loginClientId,
        clientSecret: config.auth.loginClientSecret,
        redirectUri: config.auth.loginCallbackUrl,
      });
    } else {
      this.oauth = null;
    }
  }

  get configured(): boolean {
    return Boolean(this.config.auth?.configured && this.oauth);
  }

  rateLimit(bucket: keyof typeof DEFAULT_LIMITS, clientIp: string) {
    return this.limiter.check(bucket, clientIp, DEFAULT_LIMITS[bucket]);
  }

  startLogin(clientIp: string): { url: string; state: string; expiresInSeconds: number } {
    if (!this.oauth) {
      throw new LoginOAuthError(503, "not_configured", "Login OAuth is not configured");
    }
    const out = this.oauth.createAuthorizationUrl();
    this.audit.append({
      actor: "labz.auth",
      actionClass: "labz.auth.login.initiated",
      riskClass: "low",
      reversibility: "reversible",
      target: "google.oauth.login",
      outcome: "success",
      detail: { clientIp, state: out.state.slice(0, 8) + "…" },
    });
    return out;
  }

  /**
   * Complete the OAuth callback: validate state, exchange code,
   * verify the id_token, check the email allowlist. Returns a fresh
   * session payload on success.
   */
  async completeLogin(input: {
    state: string;
    code: string;
    clientIp: string;
    expectedState: string | null;
  }): Promise<
    | { ok: true; session: SessionPayload; cookie: string; claims: IdTokenClaims }
    | { ok: false; reason: AuthAttemptOutcome; message: string }
  > {
    if (!this.oauth) {
      return { ok: false, reason: "rejected_provider_error", message: "Login OAuth is not configured" };
    }
    if (!input.expectedState || input.expectedState !== input.state) {
      this.recordRejection("rejected_state", input.clientIp, null, "state mismatch");
      return { ok: false, reason: "rejected_state", message: "Invalid login state" };
    }
    if (!this.oauth.consumeState(input.state)) {
      this.recordRejection("rejected_state", input.clientIp, null, "state nonce unknown or expired");
      return { ok: false, reason: "rejected_state", message: "Invalid login state" };
    }
    try {
      const { idTokenClaims } = await this.oauth.exchangeCode(input.code);
      const email = idTokenClaims.email;
      if (!email) {
        this.recordRejection("rejected_no_email", input.clientIp, null, "id_token missing email");
        return { ok: false, reason: "rejected_no_email", message: "Google did not provide an email" };
      }
      if (idTokenClaims.email_verified !== true) {
        this.recordRejection("rejected_email_unverified", input.clientIp, email, "email_verified=false");
        return {
          ok: false,
          reason: "rejected_email_unverified",
          message: "Google reports this email as unverified",
        };
      }
      const allowed = this.config.auth?.allowedEmail ?? null;
      if (!emailMatchesAllowlist(email, allowed)) {
        this.recordRejection(
          "rejected_allowlist",
          input.clientIp,
          email,
          "email not in allowlist",
        );
        return {
          ok: false,
          reason: "rejected_allowlist",
          message: "This Google account is not authorised to access Labz",
        };
      }
      const ttl = this.config.auth?.sessionTtlSeconds ?? 7 * 24 * 60 * 60;
      const session = newSession(email, idTokenClaims.name, ttl);
      const token = signSession(this.config.auth?.sessionSecret ?? null, session);
      const cookie = buildCookie({
        name: this.config.auth?.cookieName ?? "labz_session",
        value: token,
        maxAgeSeconds: ttl,
        domain: this.config.auth?.cookieDomain ?? null,
        path: "/",
        secure: this.config.auth?.cookieSecure ?? false,
        httpOnly: true,
        sameSite: sameSiteFor(this.config),
      });
      this.audit.append({
        actor: `user:${email}`,
        actionClass: "labz.auth.login.succeeded",
        riskClass: "low",
        reversibility: "reversible",
        target: "session",
        outcome: "success",
        detail: { clientIp: input.clientIp, jti: session.jti },
      });
      return { ok: true, session, cookie, claims: idTokenClaims };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      this.recordRejection(
        "rejected_provider_error",
        input.clientIp,
        null,
        `provider error: ${msg}`,
      );
      return { ok: false, reason: "rejected_provider_error", message: "Login failed at Google" };
    }
  }

  verifyRequestSession(cookieHeader: string | undefined): SessionPayload | null {
    const cookieName = this.config.auth?.cookieName ?? "labz_session";
    const cookies = parseCookieHeader(cookieHeader);
    const token = cookies[cookieName];
    if (!token) return null;
    const result = verifySession(this.config.auth?.sessionSecret ?? null, token);
    return result.ok ? result.payload : null;
  }

  buildLogoutCookie(): string {
    return clearedCookie({
      name: this.config.auth?.cookieName ?? "labz_session",
      domain: this.config.auth?.cookieDomain ?? null,
      path: "/",
      secure: this.config.auth?.cookieSecure ?? false,
      httpOnly: true,
      sameSite: sameSiteFor(this.config),
    });
  }

  recordLogout(clientIp: string, email: string | null): void {
    this.audit.append({
      actor: email ? `user:${email}` : "labz.auth",
      actionClass: "labz.auth.logout",
      riskClass: "low",
      reversibility: "reversible",
      target: "session",
      outcome: "success",
      detail: { clientIp },
    });
  }

  recordGateRejection(reason: string, clientIp: string, path: string, method: string): void {
    this.audit.append({
      actor: "anonymous",
      actionClass: "labz.auth.request.rejected",
      riskClass: "low",
      reversibility: "reversible",
      target: `${method} ${path}`,
      outcome: "failure",
      detail: { reason, clientIp },
    });
  }

  recordRateLimit(bucket: string, clientIp: string, path: string): void {
    this.audit.append({
      actor: "anonymous",
      actionClass: "labz.auth.rate_limited",
      riskClass: "low",
      reversibility: "reversible",
      target: `${bucket} ${path}`,
      outcome: "failure",
      detail: { clientIp },
    });
  }

  private recordRejection(
    outcome: AuthAttemptOutcome,
    clientIp: string,
    email: string | null,
    reason: string,
  ): void {
    this.audit.append({
      actor: email ? `user:${email}` : "anonymous",
      actionClass: `labz.auth.login.${outcome}`,
      riskClass: "low",
      reversibility: "reversible",
      target: "google.oauth.login",
      outcome: "failure",
      detail: { clientIp, reason },
    });
  }
}

function sameSiteFor(config: AppConfig): "Lax" | "Strict" | "None" {
  const v = config.auth?.cookieSameSite ?? "lax";
  if (v === "strict") return "Strict";
  if (v === "none") return "None";
  return "Lax";
}
