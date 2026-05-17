import type { AppConfig } from "../config.js";

import { readNumber, readOptional } from "./_env.js";

export type CaptchaConfig = AppConfig["captcha"];

export function loadCaptcha(): CaptchaConfig {
  const rawProvider = (readOptional("CAPTCHA_SOLVER_PROVIDER") ?? "").toLowerCase();
  const provider: AppConfig["captcha"]["provider"] =
    rawProvider === "2captcha" ? "2captcha" : "none";
  const apiKey = readOptional("CAPTCHA_SOLVER_API_KEY");
  const liveRaw = (readOptional("CAPTCHA_SOLVER_LIVE") ?? "").toLowerCase();
  const live = liveRaw === "true" && provider !== "none" && Boolean(apiKey);
  const rawAllowlist = readOptional("CAPTCHA_SOLVER_ALLOWLIST") ?? "";
  const allowlist = new Map<string, Set<string>>();
  for (const line of rawAllowlist.split(/[,\n]/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx < 0) continue;
    const action = trimmed.slice(0, colonIdx).trim();
    const types = trimmed.slice(colonIdx + 1).trim();
    if (!action || !types) continue;
    const existing = allowlist.get(action) ?? new Set<string>();
    for (const t of types.split(",")) {
      const v = t.trim().toLowerCase();
      if (v) existing.add(v);
    }
    allowlist.set(action, existing);
  }
  return {
    live,
    provider,
    apiKey,
    timeoutMs: readNumber("CAPTCHA_SOLVER_TIMEOUT_MS", 120_000),
    allowlist: allowlist as ReadonlyMap<string, ReadonlySet<string>>,
  };
}

export function redactCaptcha(c: CaptchaConfig): Record<string, unknown> {
  return c
    ? {
        live: c.live,
        provider: c.provider,
        apiKeyPresent: Boolean(c.apiKey),
        timeoutMs: c.timeoutMs,
        allowlistPairs: [...c.allowlist.entries()].map(([action, types]) => ({
          action,
          types: [...types],
        })),
      }
    : { live: false, provider: "none", apiKeyPresent: false };
}
