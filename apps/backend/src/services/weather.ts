import type {
  WeatherCurrentResponse,
  WeatherForecastPoint,
  WeatherIcon,
  WeatherLocation,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, UpstreamError, ValidationError } from "../errors.js";

import type { AuditLog } from "./audit.js";
import { authorize, type Principal } from "./permissions.js";

type Fetcher = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<Response>;

type WeatherLog = Pick<Console, "warn" | "info" | "error">;

const TORONTO: WeatherLocation = {
  id: "toronto",
  label: "Toronto, Ontario",
  latitude: 43.6532,
  longitude: -79.3832,
  timezone: "America/Toronto",
};

const LOCATIONS: Record<string, WeatherLocation> = {
  [TORONTO.id]: TORONTO,
};

interface CacheEntry {
  response: WeatherCurrentResponse;
  storedAtMs: number;
}

interface OpenMeteoResponse {
  current?: {
    time?: string;
    temperature_2m?: number;
    weather_code?: number;
    is_day?: number;
  };
  hourly?: {
    time?: string[];
    temperature_2m?: number[];
    weather_code?: number[];
  };
}

export class WeatherService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly fetcher: Fetcher;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    opts: { fetcher?: Fetcher; logger?: WeatherLog } = {},
  ) {
    this.fetcher = opts.fetcher ?? fetch;
    this.logger = opts.logger;
  }

  private readonly logger?: WeatherLog;

  async current(locationId = "toronto"): Promise<WeatherCurrentResponse> {
    this.allow("weather.current.read");
    if ((this.config.weather?.provider ?? "open-meteo") === "none") {
      this.note("failure", locationId, { reason: "provider-disabled" });
      throw new ServiceUnavailableError("Weather provider is disabled.", {
        provider: "none",
      });
    }

    const location = LOCATIONS[locationId];
    if (!location) {
      throw new ValidationError("Unsupported weather location.", {
        location: locationId,
        supported: Object.keys(LOCATIONS),
      });
    }

    const cached = this.cache.get(location.id);
    const nowMs = Date.now();
    const ttlMs = this.config.weather?.cacheTtlMs ?? 5 * 60_000;
    if (cached && nowMs - cached.storedAtMs <= ttlMs) {
      return this.withCacheAge(cached, false);
    }

    try {
      const fresh = await this.fetchOpenMeteo(location);
      const entry = { response: fresh, storedAtMs: Date.now() };
      this.cache.set(location.id, entry);
      this.note("success", location.id, {
        provider: fresh.provider,
        forecastCount: fresh.forecast.length,
        stale: false,
      });
      return this.withCacheAge(entry, false);
    } catch (err) {
      const reason = safeReason(err);
      this.logger?.warn({ err, location: location.id }, "weather.fetch.failed");
      if (cached) {
        this.note("success", location.id, {
          provider: cached.response.provider,
          stale: true,
          reason,
        });
        return this.withCacheAge(cached, true);
      }
      this.note("failure", location.id, { provider: "open-meteo", reason });
      if (err instanceof ServiceUnavailableError || err instanceof UpstreamError) {
        throw err;
      }
      throw new UpstreamError("Weather provider unavailable.", {
        provider: "open-meteo",
      });
    }
  }

  private async fetchOpenMeteo(
    location: WeatherLocation,
  ): Promise<WeatherCurrentResponse> {
    const params = new URLSearchParams({
      latitude: String(location.latitude),
      longitude: String(location.longitude),
      current: "temperature_2m,weather_code,is_day",
      hourly: "temperature_2m,weather_code",
      forecast_hours: "6",
      temperature_unit: "celsius",
      timezone: location.timezone,
    });
    const url = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.weather?.timeoutMs ?? 4_000,
    );
    try {
      const res = await this.fetcher(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        throw new UpstreamError("Weather provider returned an error.", {
          provider: "open-meteo",
          statusCode: res.status,
        });
      }
      const body = (await res.json()) as OpenMeteoResponse;
      return normalizeOpenMeteo(
        location,
        body,
        this.config.weather?.cacheTtlMs ?? 5 * 60_000,
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private withCacheAge(entry: CacheEntry, stale: boolean): WeatherCurrentResponse {
    const cacheAgeSeconds = Math.max(
      0,
      Math.round((Date.now() - entry.storedAtMs) / 1000),
    );
    return {
      ...entry.response,
      stale,
      cacheAgeSeconds,
    };
  }

  private allow(actionClass: string): void {
    const principal: Principal = { kind: "user", id: "wasif" };
    const outcome = authorize(principal, actionClass);
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(outcome.reason ?? "Weather read denied.", {
        actionClass,
        decision: outcome.decision,
      });
    }
  }

  private note(
    outcome: "success" | "failure",
    locationId: string,
    detail: Record<string, unknown>,
  ): void {
    this.audit.append({
      actor: "user:wasif",
      actionClass: "weather.current.read",
      riskClass: "low",
      reversibility: "reversible",
      target: `weather:${locationId}`,
      outcome,
      detail,
    });
  }
}

function normalizeOpenMeteo(
  location: WeatherLocation,
  body: OpenMeteoResponse,
  cacheTtlMs: number,
): WeatherCurrentResponse {
  const current = body.current;
  const temperature = current?.temperature_2m;
  const code = current?.weather_code;
  const observedAt = current?.time;
  if (
    typeof temperature !== "number" ||
    typeof code !== "number" ||
    typeof observedAt !== "string"
  ) {
    throw new UpstreamError("Weather provider response was incomplete.", {
      provider: "open-meteo",
    });
  }

  const fetchedAt = new Date().toISOString();
  const forecast = normalizeForecast(body.hourly, observedAt).slice(0, 4);
  const condition = conditionForCode(code);
  return {
    provider: "open-meteo",
    location,
    units: { temperature: "celsius" },
    current: {
      temperatureC: Math.round(temperature),
      condition: condition.label,
      icon: condition.icon,
      weatherCode: code,
      isDay:
        typeof current?.is_day === "number"
          ? current.is_day === 1
          : null,
      observedAt,
    },
    forecast,
    fetchedAt,
    expiresAt: new Date(Date.now() + cacheTtlMs).toISOString(),
    stale: false,
    cacheAgeSeconds: 0,
  };
}

function normalizeForecast(
  hourly: OpenMeteoResponse["hourly"],
  observedAt: string,
): WeatherForecastPoint[] {
  const times = hourly?.time ?? [];
  const temps = hourly?.temperature_2m ?? [];
  const codes = hourly?.weather_code ?? [];
  const observedMs = Date.parse(observedAt);
  const out: WeatherForecastPoint[] = [];
  for (let i = 0; i < times.length; i += 1) {
    const time = times[i];
    const temp = temps[i];
    const code = codes[i];
    if (typeof time !== "string" || typeof temp !== "number" || typeof code !== "number") {
      continue;
    }
    if (Number.isFinite(observedMs) && Date.parse(time) <= observedMs) {
      continue;
    }
    const condition = conditionForCode(code);
    out.push({
      time,
      temperatureC: Math.round(temp),
      condition: condition.label,
      icon: condition.icon,
      weatherCode: code,
    });
  }
  return out;
}

function conditionForCode(code: number): { label: string; icon: WeatherIcon } {
  if (code === 0) return { label: "Clear", icon: "sun" };
  if (code === 1) return { label: "Mainly clear", icon: "cloud-sun" };
  if (code === 2) return { label: "Partly cloudy", icon: "cloud-sun" };
  if (code === 3) return { label: "Cloudy", icon: "cloud" };
  if (code === 45 || code === 48) return { label: "Fog", icon: "fog" };
  if (code >= 51 && code <= 57) return { label: "Drizzle", icon: "drizzle" };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { label: "Rain", icon: "rain" };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { label: "Snow", icon: "snow" };
  }
  if (code >= 95 && code <= 99) return { label: "Storm", icon: "storm" };
  return { label: "Weather", icon: "cloud" };
}

function safeReason(err: unknown): string {
  if (err instanceof Error) {
    return err.message.slice(0, 160);
  }
  return "unknown error";
}
