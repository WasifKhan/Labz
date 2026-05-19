import { resolve } from "node:path";

import type { AppConfig } from "../config.js";

import { readOptional, readString } from "./_env.js";

export type GoogleConfig = AppConfig["google"];

export function loadGoogle(): GoogleConfig {
  const clientId = readOptional("GOOGLE_CLIENT_ID");
  const clientSecret = readOptional("GOOGLE_CLIENT_SECRET");
  const redirectUri = readString(
    "GOOGLE_REDIRECT_URI",
    "http://localhost:4000/api/google/auth/callback",
  );
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri,
    bootstrapRefreshToken: readOptional("GOOGLE_REFRESH_TOKEN"),
    tokenPath: resolve(
      process.cwd(),
      readString("GOOGLE_TOKEN_PATH", "data/google-tokens.json"),
    ),
    successRedirectUrl: readString(
      "GOOGLE_SUCCESS_REDIRECT_URL",
      "http://localhost:5173/?google=connected",
    ),
    failureRedirectUrl: readString(
      "GOOGLE_FAILURE_REDIRECT_URL",
      "http://localhost:5173/?google=error",
    ),
    attachmentsLive:
      (readOptional("LABZ_GMAIL_ATTACHMENTS_LIVE") ?? "").toLowerCase() === "true",
  };
}

export function redactGoogle(c: GoogleConfig): Record<string, unknown> {
  return {
    configured: c.configured,
    redirectUri: c.redirectUri,
    tokenPath: c.tokenPath,
    successRedirectUrl: c.successRedirectUrl,
    failureRedirectUrl: c.failureRedirectUrl,
    bootstrapRefreshTokenPresent: Boolean(c.bootstrapRefreshToken),
    attachmentsLive: c.attachmentsLive,
  };
}
