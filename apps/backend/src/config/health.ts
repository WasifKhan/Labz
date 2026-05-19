import type { AppConfig } from "../config.js";

import { readNumber, readOptional } from "./_env.js";

export type HealthConfig = AppConfig["health"];

export function loadHealth(): HealthConfig {
  const rawProvider = (readOptional("LABZ_HEALTH_PROVIDER") ?? "none").toLowerCase();
  const provider: AppConfig["health"]["provider"] =
    rawProvider === "mock" ||
    rawProvider === "apple-health" ||
    rawProvider === "google-fit" ||
    rawProvider === "fitbit" ||
    rawProvider === "garmin" ||
    rawProvider === "oura"
      ? rawProvider
      : "none";
  const googleFitClientId = readOptional("GOOGLE_FIT_CLIENT_ID");
  const googleFitClientSecret = readOptional("GOOGLE_FIT_CLIENT_SECRET");
  const fitbitClientId = readOptional("FITBIT_CLIENT_ID");
  const fitbitClientSecret = readOptional("FITBIT_CLIENT_SECRET");
  const ouraClientId = readOptional("OURA_CLIENT_ID");
  const ouraClientSecret = readOptional("OURA_CLIENT_SECRET");
  return {
    provider,
    timeoutMs: readNumber("LABZ_HEALTH_TIMEOUT_MS", 10_000),
    appleHealth: { bridgeUrl: readOptional("APPLE_HEALTH_BRIDGE_URL") },
    googleFit: {
      configured: Boolean(googleFitClientId && googleFitClientSecret),
      clientId: googleFitClientId,
      clientSecret: googleFitClientSecret,
    },
    fitbit: {
      configured: Boolean(fitbitClientId && fitbitClientSecret),
      clientId: fitbitClientId,
      clientSecret: fitbitClientSecret,
    },
    oura: {
      configured: Boolean(ouraClientId && ouraClientSecret),
      clientId: ouraClientId,
      clientSecret: ouraClientSecret,
    },
  };
}

export function redactHealth(c: HealthConfig): Record<string, unknown> {
  return c
    ? {
        provider: c.provider,
        timeoutMs: c.timeoutMs,
        appleHealthBridgePresent: Boolean(c.appleHealth.bridgeUrl),
        googleFitConfigured: c.googleFit.configured,
        fitbitConfigured: c.fitbit.configured,
        ouraConfigured: c.oura.configured,
      }
    : { provider: "none" };
}
