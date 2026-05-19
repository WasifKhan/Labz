// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WeatherCurrentResponse } from "@labz/contracts";

import { WeatherStatus } from "./WeatherStatus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;
let originalFetch: typeof fetch;
let calls: number;
let responder: () => Response | Promise<Response>;

function weatherFixture(overrides: Partial<WeatherCurrentResponse> = {}): WeatherCurrentResponse {
  return {
    provider: "open-meteo",
    location: {
      id: "toronto",
      label: "Toronto, Ontario",
      latitude: 43.6532,
      longitude: -79.3832,
      timezone: "America/Toronto",
    },
    units: { temperature: "celsius" },
    current: {
      temperatureC: 18,
      condition: "Partly cloudy",
      icon: "cloud-sun",
      weatherCode: 2,
      isDay: true,
      observedAt: "2026-05-16T09:00",
    },
    forecast: [
      {
        time: "2026-05-16T10:00",
        temperatureC: 19,
        condition: "Partly cloudy",
        icon: "cloud-sun",
        weatherCode: 2,
      },
      {
        time: "2026-05-16T11:00",
        temperatureC: 20,
        condition: "Cloudy",
        icon: "cloud",
        weatherCode: 3,
      },
    ],
    fetchedAt: "2026-05-16T09:01:00Z",
    expiresAt: "2026-05-16T09:06:00Z",
    stale: false,
    cacheAgeSeconds: 0,
    ...overrides,
  };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  calls = 0;
  responder = () =>
    new Response(JSON.stringify(weatherFixture()), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls += 1;
    expect(url).toBe("/api/weather/current?location=toronto");
    expect(init?.credentials).toBe("include");
    return Promise.resolve(responder());
  }) as typeof fetch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = originalFetch;
});

async function renderWeather() {
  act(() => {
    root.render(<WeatherStatus />);
  });
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("WeatherStatus", () => {
  it("renders current Toronto weather and a compact hourly forecast", async () => {
    await renderWeather();

    expect(calls).toBe(1);
    expect(container.textContent).toContain("18°");
    expect(container.textContent).toContain("Partly cloudy");
    expect(container.textContent).toContain("19°");
    expect(container.querySelector(".weather-icon-cloud-sun")).not.toBeNull();
  });

  it("renders a quiet unavailable state on failure", async () => {
    responder = () =>
      new Response(JSON.stringify({ error: { message: "upstream down" } }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });

    await renderWeather();

    expect(container.textContent).toContain("weather unavailable");
    expect(container.querySelector(".weather-status-error")).not.toBeNull();
  });
});
