import type { AppConfig } from "../config.js";

import { clampInt, readNumber, readOptional, readString } from "./_env.js";

export type AuthConfig = AppConfig["auth"];

export function loadAuth(nodeEnv: AppConfig["nodeEnv"]): AuthConfig {
  const isProd = nodeEnv === "production";
  const loginClientId =
    readOptional("AUTH_GOOGLE_CLIENT_ID") ?? readOptional("WAZ_AUTH_GOOGLE_CLIENT_ID");
  const loginClientSecret =
    readOptional("AUTH_GOOGLE_CLIENT_SECRET") ?? readOptional("WAZ_AUTH_GOOGLE_CLIENT_SECRET");
  const sessionSecret = readOptional("AUTH_SESSION_SECRET") ?? readOptional("WAZ_SESSION_SECRET");
  const allowedEmailRaw = readOptional("WAZ_ALLOWED_EMAIL");
  const allowedEmail = allowedEmailRaw ? allowedEmailRaw.trim().toLowerCase() : null;
  const appOrigin = readOptional("WAZ_APP_ORIGIN");
  const allowedOriginsCsv = readOptional("WAZ_ALLOWED_ORIGINS") ?? "";
  const allowedOrigins: string[] = [];
  const seenOrigin = new Set<string>();
  const pushOrigin = (raw: string) => {
    const v = raw.trim().replace(/\/$/, "");
    if (!v || seenOrigin.has(v)) return;
    seenOrigin.add(v);
    allowedOrigins.push(v);
  };
  if (appOrigin) pushOrigin(appOrigin);
  for (const raw of allowedOriginsCsv.split(",")) pushOrigin(raw);

  const loginCallbackUrl = readString(
    "AUTH_LOGIN_CALLBACK_URL",
    appOrigin
      ? `${appOrigin.replace(/\/$/, "")}/api/auth/google/callback`
      : "http://localhost:4000/api/auth/google/callback",
  );
  const loginPageUrl = readString(
    "AUTH_LOGIN_PAGE_URL",
    appOrigin ? `${appOrigin.replace(/\/$/, "")}/login` : "http://localhost:5173/login",
  );
  const postLoginRedirect = readString(
    "AUTH_POST_LOGIN_REDIRECT",
    appOrigin ? `${appOrigin.replace(/\/$/, "")}/` : "http://localhost:5173/",
  );
  const postLoginFailureRedirect = readString(
    "AUTH_POST_LOGIN_FAILURE_REDIRECT",
    appOrigin
      ? `${appOrigin.replace(/\/$/, "")}/access-denied`
      : "http://localhost:5173/access-denied",
  );

  const cookieDomain = readOptional("AUTH_COOKIE_DOMAIN");
  const cookieSecureRaw = readOptional("AUTH_COOKIE_SECURE");
  const cookieSecure = cookieSecureRaw
    ? cookieSecureRaw.toLowerCase() === "true"
    : isProd;
  const sameSiteRaw = (readOptional("AUTH_COOKIE_SAMESITE") ?? "lax").toLowerCase();
  const cookieSameSite: AppConfig["auth"]["cookieSameSite"] =
    sameSiteRaw === "strict" || sameSiteRaw === "none" ? sameSiteRaw : "lax";

  const sessionTtlSeconds = clampInt(
    readNumber("AUTH_SESSION_TTL_SECONDS", 7 * 24 * 60 * 60),
    5 * 60,
    30 * 24 * 60 * 60,
  );

  const devBypassRaw = (readOptional("WAZ_ENABLE_DEV_AUTH_BYPASS") ?? "").toLowerCase();
  const devBypass = devBypassRaw === "true";

  const sessionSecretOk = Boolean(sessionSecret && sessionSecret.length >= 32);
  const configured = Boolean(
    loginClientId && loginClientSecret && sessionSecretOk && allowedEmail,
  );

  return {
    configured,
    loginClientId,
    loginClientSecret,
    loginCallbackUrl,
    postLoginRedirect,
    postLoginFailureRedirect,
    loginPageUrl,
    allowedEmail,
    sessionSecret,
    cookieName: readString("AUTH_COOKIE_NAME", "waz_session"),
    cookieDomain,
    cookieSecure,
    cookieSameSite,
    sessionTtlSeconds,
    appOrigin,
    allowedOrigins,
    devBypass,
  };
}

export function redactAuth(c: AuthConfig): Record<string, unknown> {
  return c
    ? {
        configured: c.configured,
        loginClientIdPresent: Boolean(c.loginClientId),
        loginClientSecretPresent: Boolean(c.loginClientSecret),
        loginCallbackUrl: c.loginCallbackUrl,
        loginPageUrl: c.loginPageUrl,
        postLoginRedirect: c.postLoginRedirect,
        postLoginFailureRedirect: c.postLoginFailureRedirect,
        allowedEmailPresent: Boolean(c.allowedEmail),
        sessionSecretPresent: Boolean(c.sessionSecret),
        cookieName: c.cookieName,
        cookieDomain: c.cookieDomain,
        cookieSecure: c.cookieSecure,
        cookieSameSite: c.cookieSameSite,
        sessionTtlSeconds: c.sessionTtlSeconds,
        appOrigin: c.appOrigin,
        allowedOriginCount: c.allowedOrigins.length,
        devBypass: c.devBypass,
      }
    : { configured: false };
}
