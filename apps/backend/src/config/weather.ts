import type { AppConfig } from "../config.js";

import { clampInt, readNumber, readOptional } from "./_env.js";

export type WeatherConfig = AppConfig["weather"];

export function loadWeather(): WeatherConfig {
  const rawProvider = (readOptional("LABZ_WEATHER_PROVIDER") ?? "open-meteo").toLowerCase();
  const provider: AppConfig["weather"]["provider"] =
    rawProvider === "none" ? "none" : "open-meteo";
  return {
    provider,
    timeoutMs: clampInt(readNumber("LABZ_WEATHER_TIMEOUT_MS", 4_000), 500, 30_000),
    cacheTtlMs: clampInt(
      readNumber("LABZ_WEATHER_CACHE_TTL_MS", 5 * 60_000),
      30_000,
      60 * 60_000,
    ),
    staleAfterMs: clampInt(
      readNumber("LABZ_WEATHER_STALE_AFTER_MS", 30 * 60_000),
      60_000,
      6 * 60 * 60_000,
    ),
  };
}

export function redactWeather(c: WeatherConfig): Record<string, unknown> {
  return c
    ? {
        provider: c.provider,
        timeoutMs: c.timeoutMs,
        cacheTtlMs: c.cacheTtlMs,
        staleAfterMs: c.staleAfterMs,
      }
    : { provider: "open-meteo" };
}
