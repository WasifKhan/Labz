import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Application-session cookie helpers (ADR-0022).
 *
 * The session cookie is a base64url(payload) + "." + base64url(sig)
 * pair where `sig = HMAC-SHA256(secret, payload)`. No JWT library —
 * Node's crypto is enough and the payload shape is fixed.
 *
 * Payload (JSON):
 *   { sub: "labeeb", email, name?, iat, exp, jti }
 *
 * - `sub`/`email`: identifies the only allowed principal. `email` is
 *   the normalized lowercase address the user signed in with.
 * - `iat` / `exp`: seconds-since-epoch. Verification rejects expired
 *   and not-yet-valid tokens with a 60s leeway (clock skew).
 * - `jti`: random 16-byte id. Helps audit-log correlate the cookie's
 *   issuance event to the request that presented it.
 *
 * The secret must be >= 32 bytes; shorter secrets refuse to sign.
 */

const ENC = "base64url" as const;
const CLOCK_SKEW_SECONDS = 60;

export interface SessionPayload {
  /** Always "labeeb" for this product. */
  sub: "labeeb";
  /** Normalized lowercase email. */
  email: string;
  /** Display name from the id_token, when provided. */
  name?: string;
  /** Issued-at, seconds since epoch. */
  iat: number;
  /** Expires-at, seconds since epoch. */
  exp: number;
  /** Random 16-byte id, hex. */
  jti: string;
}

export type VerifyResult =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "expired" | "not_yet_valid" | "schema" };

function assertSecret(secret: string | null): asserts secret is string {
  if (!secret || secret.length < 32) {
    throw new Error("session secret missing or < 32 chars");
  }
}

function signPayloadString(secret: string, payloadB64: string): string {
  const sig = createHmac("sha256", secret).update(payloadB64).digest();
  return Buffer.from(sig).toString(ENC);
}

export function signSession(
  secret: string | null,
  payload: SessionPayload,
): string {
  assertSecret(secret);
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(ENC);
  const sigB64 = signPayloadString(secret, payloadB64);
  return `${payloadB64}.${sigB64}`;
}

export function verifySession(
  secret: string | null,
  token: string,
  now: number = Math.floor(Date.now() / 1000),
): VerifyResult {
  if (!secret || secret.length < 32) return { ok: false, reason: "bad_signature" };
  const dot = token.indexOf(".");
  if (dot < 0 || dot === token.length - 1) return { ok: false, reason: "malformed" };
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);

  const expected = signPayloadString(secret, payloadB64);
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, ENC).toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as { sub?: unknown }).sub !== "labeeb" ||
    typeof (parsed as { email?: unknown }).email !== "string" ||
    typeof (parsed as { iat?: unknown }).iat !== "number" ||
    typeof (parsed as { exp?: unknown }).exp !== "number" ||
    typeof (parsed as { jti?: unknown }).jti !== "string"
  ) {
    return { ok: false, reason: "schema" };
  }

  const payload = parsed as SessionPayload;
  if (now + CLOCK_SKEW_SECONDS < payload.iat) {
    return { ok: false, reason: "not_yet_valid" };
  }
  if (now - CLOCK_SKEW_SECONDS > payload.exp) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true, payload };
}

export function newSession(
  email: string,
  name: string | undefined,
  ttlSeconds: number,
  now: number = Math.floor(Date.now() / 1000),
): SessionPayload {
  return {
    sub: "labeeb",
    email: email.trim().toLowerCase(),
    ...(name ? { name } : {}),
    iat: now,
    exp: now + ttlSeconds,
    jti: randomBytes(16).toString("hex"),
  };
}

/** Build a Set-Cookie header value for the session cookie. */
export interface CookieAttrs {
  name: string;
  value: string;
  maxAgeSeconds?: number;
  domain?: string | null;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "Lax" | "Strict" | "None";
}

export function buildCookie(attrs: CookieAttrs): string {
  const parts: string[] = [`${attrs.name}=${attrs.value}`];
  parts.push(`Path=${attrs.path ?? "/"}`);
  if (attrs.maxAgeSeconds !== undefined) parts.push(`Max-Age=${attrs.maxAgeSeconds}`);
  if (attrs.domain) parts.push(`Domain=${attrs.domain}`);
  if (attrs.secure) parts.push("Secure");
  if (attrs.httpOnly !== false) parts.push("HttpOnly");
  if (attrs.sameSite) parts.push(`SameSite=${attrs.sameSite}`);
  return parts.join("; ");
}

/** Parse `Cookie:` header into a name→value map. Tolerant of duplicates. */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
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

/** Sameer cookie variant for clearing the session. */
export function clearedCookie(attrs: Omit<CookieAttrs, "value" | "maxAgeSeconds">): string {
  return buildCookie({ ...attrs, value: "", maxAgeSeconds: 0 });
}
