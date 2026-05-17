import type { AppConfig } from "../config.js";

import { readNumber, readOptional, readString } from "./_env.js";

export type BankingConfig = AppConfig["banking"];

export function loadBanking(): BankingConfig {
  const rawProvider = (readOptional("BANKING_PROVIDER") ?? "none").toLowerCase();
  const provider: AppConfig["banking"]["provider"] =
    rawProvider === "plaid" || rawProvider === "flinks" || rawProvider === "mock"
      ? rawProvider
      : "none";
  const plaidClientId = readOptional("PLAID_CLIENT_ID");
  const plaidClientSecret = readOptional("PLAID_CLIENT_SECRET");
  const plaidAccessToken = readOptional("PLAID_ACCESS_TOKEN");
  const rawEnv = (readOptional("PLAID_ENV") ?? "sandbox").toLowerCase();
  const plaidEnvironment: AppConfig["banking"]["plaid"]["environment"] =
    rawEnv === "production" || rawEnv === "development" ? rawEnv : "sandbox";
  const filterRaw = readOptional("BANKING_ACCOUNT_IDS");
  const accountFilter = filterRaw
    ? filterRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : null;
  const windowDaysRaw = readNumber("BANKING_RECENT_WINDOW_DAYS", 14);
  const recentWindowDays = Math.min(
    Math.max(Math.trunc(windowDaysRaw), 1),
    90,
  );
  return {
    provider,
    institutionName: readString("BANKING_INSTITUTION_NAME", "CIBC"),
    accountFilter: accountFilter && accountFilter.length > 0 ? accountFilter : null,
    recentWindowDays,
    timeoutMs: readNumber("BANKING_TIMEOUT_MS", 10_000),
    plaid: {
      configured: Boolean(
        plaidClientId && plaidClientSecret && plaidAccessToken,
      ),
      clientId: plaidClientId,
      clientSecret: plaidClientSecret,
      environment: plaidEnvironment,
      accessToken: plaidAccessToken,
    },
  };
}

export function redactBanking(c: BankingConfig): Record<string, unknown> {
  return {
    provider: c.provider,
    institutionName: c.institutionName,
    accountFilterCount: c.accountFilter?.length ?? 0,
    recentWindowDays: c.recentWindowDays,
    timeoutMs: c.timeoutMs,
    plaid: {
      configured: c.plaid.configured,
      environment: c.plaid.environment,
      clientIdPresent: Boolean(c.plaid.clientId),
      accessTokenPresent: Boolean(c.plaid.accessToken),
    },
  };
}
