import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { AppConfig } from "../src/config.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { WeatherService } from "../src/services/weather.js";

function config(overrides: Partial<AppConfig["weather"]> = {}): AppConfig {
  return {
    weather: {
      provider: "open-meteo",
      timeoutMs: 1_000,
      cacheTtlMs: 5 * 60_000,
      staleAfterMs: 10 * 60_000,
      ...overrides,
    },
  } as AppConfig;
}

function openMeteoBody() {
  return {
    current: {
      time: "2026-05-16T09:00",
      temperature_2m: 18.4,
      weather_code: 2,
      is_day: 1,
    },
    hourly: {
      time: [
        "2026-05-16T09:00",
        "2026-05-16T10:00",
        "2026-05-16T11:00",
        "2026-05-16T12:00",
        "2026-05-16T13:00",
      ],
      temperature_2m: [18.4, 19.1, 20.2, 21.3, 21.8],
      weather_code: [2, 2, 3, 61, 61],
    },
  };
}

describe("WeatherService", () => {
  it("normalizes current Toronto weather and the next few hours", async () => {
    let calls = 0;
    const audit = new InMemoryAuditLog(20);
    const service = new WeatherService(config(), audit, {
      fetcher: async () => {
        calls += 1;
        return new Response(JSON.stringify(openMeteoBody()), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const weather = await service.current("toronto");

    assert.equal(calls, 1);
    assert.equal(weather.provider, "open-meteo");
    assert.equal(weather.location.label, "Toronto, Ontario");
    assert.equal(weather.units.temperature, "celsius");
    assert.equal(weather.current.temperatureC, 18);
    assert.equal(weather.current.condition, "Partly cloudy");
    assert.equal(weather.forecast.length, 4);
    assert.equal(weather.forecast[0]?.temperatureC, 19);
    assert.equal(weather.stale, false);
    assert.equal(
      audit.list({ actionPrefix: "weather.current.read" }).total,
      1,
    );
  });

  it("serves cached weather without refetching inside the ttl", async () => {
    let calls = 0;
    const service = new WeatherService(config(), new InMemoryAuditLog(20), {
      fetcher: async () => {
        calls += 1;
        return new Response(JSON.stringify(openMeteoBody()), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    await service.current("toronto");
    await service.current("toronto");

    assert.equal(calls, 1);
  });

  it("returns stale cached weather when refresh fails after a prior success", async () => {
    let calls = 0;
    const service = new WeatherService(
      config({ cacheTtlMs: 1 }),
      new InMemoryAuditLog(20),
      {
        fetcher: async () => {
          calls += 1;
          if (calls === 1) {
            return new Response(JSON.stringify(openMeteoBody()), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          throw new Error("network down");
        },
        logger: {
          warn: () => {},
          info: () => {},
          error: () => {},
        },
      },
    );

    await service.current("toronto");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const weather = await service.current("toronto");

    assert.equal(calls, 2);
    assert.equal(weather.stale, true);
    assert.equal(weather.current.temperatureC, 18);
  });

  it("fails safely when the provider is disabled", async () => {
    const service = new WeatherService(
      config({ provider: "none" }),
      new InMemoryAuditLog(20),
    );

    await assert.rejects(
      service.current("toronto"),
      /Weather provider is disabled/,
    );
  });
});
