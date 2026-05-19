// ---------- Application sign-in / session (ADR-0022) -------------------
//
// Labz is single-user. Sign-in is Google OAuth, restricted to a single
// allowlisted email (`labeeb.k1112@gmail.com` in production). No
// usernames, no passwords, no anonymous mode. See ADR-0022.

export interface AuthSessionResponse {
  /** True iff the request carried a valid, unexpired session cookie. */
  authenticated: boolean;
  /** Signed-in Google email (lowercase). Only present when authenticated. */
  email: string | null;
  /** Display name from the Google id_token, when available. */
  name: string | null;
  /** Session expiry in seconds since epoch. Null when unauthenticated. */
  expiresAt: number | null;
  /**
   * True iff this deployment is running in production. The login page
   * uses this to refuse to render a dev-bypass affordance even if one
   * existed in the SPA bundle.
   */
  production: boolean;
  /**
   * True iff the server has a fully configured login OAuth client
   * (client id + secret + allowed email + session secret). When false,
   * the login page surfaces a "deployment not configured" message
   * instead of pretending Google sign-in works.
   */
  loginConfigured: boolean;
}

export interface AuthLoginUrlResponse {
  /** Google consent URL to redirect the browser to. */
  url: string;
  /** State nonce, also stored as a single-use HttpOnly cookie. */
  state: string;
  /** State TTL in seconds. */
  expiresInSeconds: number;
}

export interface AuthLogoutResponse {
  ok: true;
}

