import { randomBytes } from "node:crypto";

import { GOOGLE_REQUESTED_SCOPES, validateScopeString } from "./scopes.js";
import type { StoredTokens, TokenStore } from "./token-store.js";

/**
 * Google OAuth 2.0 client (web flow, offline access).
 *
 * Scope is foundation-slice only (ADR-0004): authorization-code
 * exchange, refresh, revoke, and a state-nonce store. No SDK
 * dependency — Node 20's native `fetch` is sufficient.
 *
 * Hard rules:
 *   - The client secret is never logged.
 *   - State nonces are single-use and expire after `STATE_TTL_MS`.
 *   - A single in-flight refresh is shared; concurrent callers
 *     await the same refresh rather than issuing parallel ones.
 *   - Tokens that come back with forbidden scopes (per `scopes.ts`)
 *     are rejected: the connector refuses to act on a widened
 *     grant.
 */

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TOKEN_REFRESH_LEEWAY_MS = 60 * 1000; // refresh 1m before expiry

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface OAuthAuthorizeUrl {
  url: string;
  state: string;
  expiresInSeconds: number;
  scopes: string[];
}

export interface ScopeValidationFailure {
  granted: string[];
  forbidden: string[];
}

export class OAuthScopeWidenedError extends Error {
  readonly granted: string[];
  readonly forbidden: string[];
  constructor(detail: ScopeValidationFailure) {
    super(
      `Google returned a token with forbidden scopes (${detail.forbidden.join(", ")}). ` +
        "Refusing to persist; re-run the consent flow without widening scopes.",
    );
    this.name = "OAuthScopeWidenedError";
    this.granted = detail.granted;
    this.forbidden = detail.forbidden;
  }
}

export class OAuthUpstreamError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "OAuthUpstreamError";
    this.status = status;
    this.code = code;
  }
}

interface StateEntry {
  createdAt: number;
}

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export class GoogleOAuthClient {
  private readonly stateNonces = new Map<string, StateEntry>();
  private refreshPromise: Promise<StoredTokens> | null = null;

  constructor(
    private readonly cfg: GoogleOAuthConfig,
    private readonly store: TokenStore,
    /** Override for tests. Defaults to the real fetch. */
    private readonly fetchImpl: typeof fetch = fetch,
    /** Override for tests. Defaults to Date.now. */
    private readonly nowMs: () => number = Date.now,
  ) {}

  /** Build the consent URL and remember the state. */
  createAuthorizationUrl(): OAuthAuthorizeUrl {
    const state = randomBytes(24).toString("base64url");
    this.stateNonces.set(state, { createdAt: this.nowMs() });
    this.sweepStateNonces();

    const params = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: this.cfg.redirectUri,
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      scope: GOOGLE_REQUESTED_SCOPES.join(" "),
      state,
    });
    return {
      url: `${AUTH_ENDPOINT}?${params.toString()}`,
      state,
      expiresInSeconds: Math.floor(STATE_TTL_MS / 1000),
      scopes: [...GOOGLE_REQUESTED_SCOPES],
    };
  }

  /** Consume a state nonce. Returns false if unknown / expired / already used. */
  consumeState(state: string): boolean {
    this.sweepStateNonces();
    const entry = this.stateNonces.get(state);
    if (!entry) return false;
    this.stateNonces.delete(state);
    return this.nowMs() - entry.createdAt <= STATE_TTL_MS;
  }

  /** Exchange an authorization code for tokens and persist them. */
  async exchangeCode(code: string): Promise<StoredTokens> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
      redirect_uri: this.cfg.redirectUri,
    });
    const res = await this.postForm(TOKEN_ENDPOINT, body);
    const tokens = parseTokenResponse(res, this.nowMs(), {
      refreshTokenFallback: null,
      bootstrappedFromEnv: false,
    });
    const v = validateScopeString(tokens.scope);
    if (!v.ok) {
      throw new OAuthScopeWidenedError({ granted: v.granted, forbidden: v.forbidden });
    }
    await this.store.save(tokens);
    return tokens;
  }

  /** Seed the store from a refresh token already in env. Returns null if missing. */
  async bootstrapFromRefreshToken(refreshToken: string): Promise<StoredTokens> {
    const tokens = await this.refreshAccessToken(refreshToken, {
      bootstrappedFromEnv: true,
    });
    return tokens;
  }

  /** Get a valid access token, refreshing if expired. Returns null when disconnected. */
  async getAccessToken(): Promise<StoredTokens | null> {
    const existing = await this.store.load();
    if (!existing) return null;
    if (existing.accessTokenExpiresAt - TOKEN_REFRESH_LEEWAY_MS > this.nowMs()) {
      return existing;
    }
    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshAccessToken(existing.refreshToken, {
        bootstrappedFromEnv: existing.bootstrappedFromEnv,
      }).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  /** Force a refresh of the access token. */
  async refreshAccessToken(
    refreshToken: string,
    opts: { bootstrappedFromEnv: boolean },
  ): Promise<StoredTokens> {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
    });
    const res = await this.postForm(TOKEN_ENDPOINT, body);
    const tokens = parseTokenResponse(res, this.nowMs(), {
      // Google typically does not return a new refresh token on
      // refresh; reuse the existing one.
      refreshTokenFallback: refreshToken,
      bootstrappedFromEnv: opts.bootstrappedFromEnv,
    });
    const v = validateScopeString(tokens.scope);
    if (!v.ok) {
      throw new OAuthScopeWidenedError({ granted: v.granted, forbidden: v.forbidden });
    }
    await this.store.save(tokens);
    return tokens;
  }

  /** Best-effort upstream revoke; returns whether Google ack'd it. */
  async revoke(refreshToken: string): Promise<boolean> {
    try {
      const res = await this.fetchImpl(
        `${REVOKE_ENDPOINT}?token=${encodeURIComponent(refreshToken)}`,
        { method: "POST" },
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Fetch the connected account's identity. Requires `openid email profile`. */
  async fetchIdentity(accessToken: string): Promise<{ email: string; displayName: string | null }> {
    const res = await this.fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new OAuthUpstreamError(res.status, null, "Failed to read userinfo");
    }
    const j = (await res.json()) as { email?: string; name?: string };
    if (!j.email) {
      throw new OAuthUpstreamError(200, null, "userinfo response missing email");
    }
    return { email: j.email, displayName: j.name ?? null };
  }

  private async postForm(url: string, body: URLSearchParams): Promise<RawTokenResponse> {
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const text = await res.text();
    let json: RawTokenResponse;
    try {
      json = JSON.parse(text) as RawTokenResponse;
    } catch {
      throw new OAuthUpstreamError(res.status, null, "Non-JSON OAuth response");
    }
    if (!res.ok || json.error) {
      throw new OAuthUpstreamError(
        res.status,
        json.error ?? null,
        json.error_description ?? json.error ?? `OAuth request failed: ${res.status}`,
      );
    }
    return json;
  }

  private sweepStateNonces(): void {
    const now = this.nowMs();
    for (const [k, v] of this.stateNonces) {
      if (now - v.createdAt > STATE_TTL_MS) this.stateNonces.delete(k);
    }
  }
}

function parseTokenResponse(
  res: RawTokenResponse,
  nowMs: number,
  opts: { refreshTokenFallback: string | null; bootstrappedFromEnv: boolean },
): StoredTokens {
  const access = res.access_token;
  if (!access) throw new OAuthUpstreamError(0, null, "OAuth response missing access_token");
  const refresh = res.refresh_token ?? opts.refreshTokenFallback;
  if (!refresh)
    throw new OAuthUpstreamError(
      0,
      null,
      "OAuth response missing refresh_token. Re-run the consent flow with prompt=consent.",
    );
  const expiresInSeconds = typeof res.expires_in === "number" ? res.expires_in : 3600;
  return {
    accessToken: access,
    refreshToken: refresh,
    accessTokenExpiresAt: nowMs + expiresInSeconds * 1000,
    scope: res.scope ?? "",
    tokenType: res.token_type ?? "Bearer",
    savedAt: nowMs,
    bootstrappedFromEnv: opts.bootstrappedFromEnv,
  };
}
