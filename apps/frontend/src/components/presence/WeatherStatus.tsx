import { useEffect, useMemo, useState } from "react";
import type { WeatherCurrentResponse, WeatherForecastPoint, WeatherIcon } from "@labz/contracts";

import { api, errorMessage } from "../../lib/api";

type WeatherState =
  | { state: "loading" }
  | { state: "ok"; value: WeatherCurrentResponse; failedRefresh?: boolean }
  | { state: "error"; message: string };

const REFRESH_MS = 10 * 60_000;

export function WeatherStatus(): JSX.Element {
  const [weather, setWeather] = useState<WeatherState>({ state: "loading" });

  useEffect(() => {
    let cancelled = false;

    const refresh = () => {
      void api.weather("toronto").then(
        (value) => {
          if (cancelled) return;
          setWeather({ state: "ok", value });
        },
        (err) => {
          if (cancelled) return;
          const message = errorMessage(err).message;
          setWeather((prev) =>
            prev.state === "ok"
              ? { state: "ok", value: { ...prev.value, stale: true }, failedRefresh: true }
              : { state: "error", message },
          );
        },
      );
    };

    refresh();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      refresh();
    }, REFRESH_MS);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  if (weather.state === "loading") {
    return (
      <div className="weather-status weather-status-loading" role="status" aria-label="Weather loading">
        <span className="weather-icon weather-icon-loading" aria-hidden="true" />
        <span className="weather-temp">--</span>
        <span className="weather-condition">Toronto</span>
      </div>
    );
  }

  if (weather.state === "error") {
    return (
      <div
        className="weather-status weather-status-error"
        role="status"
        aria-label={`Toronto weather unavailable: ${weather.message}`}
      >
        <span className="weather-icon weather-icon-error" aria-hidden="true" />
        <span className="weather-temp">--</span>
        <span className="weather-condition">weather unavailable</span>
      </div>
    );
  }

  return <WeatherDisplay data={weather.value} failedRefresh={weather.failedRefresh} />;
}

function WeatherDisplay({
  data,
  failedRefresh,
}: {
  data: WeatherCurrentResponse;
  failedRefresh?: boolean;
}) {
  const forecast = useMemo(() => data.forecast.slice(0, 3), [data.forecast]);
  const stale = data.stale || failedRefresh;
  const label = [
    `${data.location.label} weather`,
    `${data.current.temperatureC} C`,
    data.current.condition,
    forecast.length > 0 ? `next: ${forecast.map(formatForecast).join(", ")}` : null,
    stale ? "stale" : null,
  ].filter(Boolean).join(", ");

  return (
    <div
      className={`weather-status weather-status-ok${stale ? " weather-status-stale" : ""}`}
      role="status"
      aria-label={label}
      title={label}
    >
      <span className={`weather-icon weather-icon-${data.current.icon}`} aria-hidden="true">
        <WeatherGlyph icon={data.current.icon} />
      </span>
      <span className="weather-main">
        <span className="weather-temp">{data.current.temperatureC}°</span>
        <span className="weather-condition">{data.current.condition}</span>
      </span>
      {forecast.length > 0 ? (
        <span className="weather-forecast" aria-hidden="true">
          {forecast.map((point) => (
            <span key={point.time} className="weather-forecast-point">
              {formatForecast(point)}
            </span>
          ))}
        </span>
      ) : null}
      {stale ? <span className="weather-stale">stale</span> : null}
    </div>
  );
}

function WeatherGlyph({ icon }: { icon: WeatherIcon }) {
  return <span className="weather-glyph" data-icon={icon} />;
}

function formatForecast(point: WeatherForecastPoint): string {
  const hourPart = point.time.slice(11, 13);
  const hour24 = Number(hourPart);
  const hour = Number.isFinite(hour24)
    ? `${hour24 % 12 === 0 ? 12 : hour24 % 12}${hour24 >= 12 ? "pm" : "am"}`
    : point.time;
  return `${hour} ${point.temperatureC}°`;
}
