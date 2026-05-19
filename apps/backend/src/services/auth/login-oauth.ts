import { randomBytes } from "node:crypto";

/**
 * Application-login Google OAuth client (ADR-0022).
 *
 * Distinct from `providers/google/oauth-client.ts`, which grants Labz
 * access to Labeeb's Gmail / Drive / Calendar. THIS client decides
 * whether the browser is allowed to see Labz at all.
 *
 * Scope is `openid email profile` only — never the API scopes. The
 * code-exchange returns an id_token; we parse the JWT payload but
 * deliberately do NOT verify the JWT signature against Google's
 * JWKS. Reason: the id_token is delivered over a direct
 * server-to-Google TLS POST (we initiated it, Google replied), so
 * the channel is the signature. This matches the OAuth 2.0
 * Authorization Code flow's threat model for confidential clients.
 *
 * If a future requirement adds public-client mode (PKCE, no client
 * secret), this would need full JWS verification.
 */

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const STATE_TTL_MS = 10 * 60 * 1000;

const SCOPES = ["openid", "email", "profile"] as const;

export interface LoginOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface AuthorizeUrl {
  url: string;
  state: string;
  expiresInSeconds: number;
}

export class LoginOAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "LoginOAuthError";
  }
}

export interface IdTokenClaims {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  given_name?: string;
  picture?: string;
  iss: string;
  aud: string;
  iat?: number;
  exp?: number;
  hd?: string;
}

interface RawTokenResponse {
  access_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export class LoginOAuthClient {
  private readonly stateNonces = new Map<string, { createdAt: number }>();

  constructor(
    private readonly cfg: LoginOAuthConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowMs: () => number = Date.now,
  ) {}

  /** Build the Google consent URL and remember the state nonce. */
  createAuthorizationUrl(): AuthorizeUrl {
    const state = randomBytes(24).toString("base64url");
    this.stateNonces.set(state, { createdAt: this.nowMs() });
    this.sweepStateNonces();
    const params = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: this.cfg.redirectUri,
      response_type: "code",
      scope: SCOPES.join(" "),
      access_type: "online",
      // Login does not need offline access. `prompt=select_account`
      // surfaces the account chooser so the wrong-account case
      // produces a clean rejection rather than a confusing silent
      // continue.
      prompt: "select_account",
      include_granted_scopes: "true",
      state,
    });
    return {
      url: `${AUTH_ENDPOINT}?${params.toString()}`,
      state,
      expiresInSeconds: Math.floor(STATE_TTL_MS / 1000),
    };
  }

  /** Mark a state as consumed. Returns true iff it was valid and unexpired. */
  consumeState(state: string): boolean {
    const entry = this.stateNonces.get(state);
    if (!entry) return false;
    this.stateNonces.delete(state);
    return this.nowMs() - entry.createdAt <= STATE_TTL_MS;
  }

  /** Exchange the authorization code for tokens. */
  async exchangeCode(code: string): Promise<{ idTokenClaims: IdTokenClaims; rawIdToken: string }> {
    const body = new URLSearchParams({
      code,
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
      redirect_uri: this.cfg.redirectUri,
      grant_type: "authorization_code",
    });
    let res: Response;
    try {
      res = await this.fetchImpl(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch (err) {
      throw new LoginOAuthError(
        502,
        "network_error",
        `Token exchange failed: ${(err as Error).message}`,
      );
    }
    let json: RawTokenResponse;
    try {
      json = (await res.json()) as RawTokenResponse;
    } catch {
      throw new LoginOAuthError(502, "bad_response", "Token endpoint returned non-JSON");
    }
    if (!res.ok || json.error) {
      throw new LoginOAuthError(
        res.status,
        json.error ?? null,
        json.error_description ?? `Token exchange failed (${res.status})`,
      );
    }
    if (!json.id_token) {
      throw new LoginOAuthError(502, "missing_id_token", "Google did not return an id_token");
    }
    const claims = decodeIdTokenClaims(json.id_token);
    if (claims.aud !== this.cfg.clientId) {
      throw new LoginOAuthError(401, "aud_mismatch", "id_token audience does not match client id");
    }
    if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") {
      throw new LoginOAuthError(401, "iss_mismatch", "id_token issuer is not Google");
    }
    if (typeof claims.email !== "string" || !claims.email) {
      throw new LoginOAuthError(401, "no_email", "id_token did not include an email");
    }
    if (claims.email_verified !== true) {
      throw new LoginOAuthError(401, "email_unverified", "Google reports the email as unverified");
    }
    return { idTokenClaims: claims, rawIdToken: json.id_token };
  }

  private sweepStateNonces(): void {
    const cutoff = this.nowMs() - STATE_TTL_MS;
    for (const [key, entry] of this.stateNonces) {
      if (entry.createdAt < cutoff) this.stateNonces.delete(key);
    }
  }
}

/** Decode the payload segment of a JWT without verifying the signature. */
export function decodeIdTokenClaims(jwt: string): IdTokenClaims {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new LoginOAuthError(502, "bad_id_token", "id_token is not a JWT");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
  } catch {
    throw new LoginOAuthError(502, "bad_id_token", "id_token payload is not JSON");
  }
  if (!payload || typeof payload !== "object") {
    throw new LoginOAuthError(502, "bad_id_token", "id_token payload is not an object");
  }
  return payload as IdTokenClaims;
}

/**
 * Compare a Google-supplied email against the configured allowlist.
 * Case-insensitive, trims whitespace. Returns true iff the candidate
 * matches the allowed address.
 */
export function emailMatchesAllowlist(
  candidate: string | null | undefined,
  allowed: string | null | undefined,
): boolean {
  if (!candidate || !allowed) return false;
  return candidate.trim().toLowerCase() === allowed.trim().toLowerCase();
}
