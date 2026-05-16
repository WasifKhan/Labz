// ---------- Weather (ADR-0025) ----------------------------------------

export type WeatherProviderId = "open-meteo";

export type WeatherIcon =
  | "sun"
  | "cloud-sun"
  | "cloud"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "storm";

export interface WeatherLocation {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  timezone: string;
}

export interface WeatherCurrentConditions {
  temperatureC: number;
  condition: string;
  icon: WeatherIcon;
  weatherCode: number;
  isDay: boolean | null;
  observedAt: string;
}

export interface WeatherForecastPoint {
  time: string;
  temperatureC: number;
  condition: string;
  icon: WeatherIcon;
  weatherCode: number;
}

export interface WeatherCurrentResponse {
  provider: WeatherProviderId;
  location: WeatherLocation;
  units: {
    temperature: "celsius";
  };
  current: WeatherCurrentConditions;
  forecast: WeatherForecastPoint[];
  fetchedAt: string;
  expiresAt: string;
  stale: boolean;
  cacheAgeSeconds: number;
}

