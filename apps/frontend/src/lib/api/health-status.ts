import type {
  HealthResponse,
  IntegrationsResponse,
  StatusResponse,
  WeatherCurrentResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const health = () => request<HealthResponse>("/health");
export const status = () => request<StatusResponse>("/api/status");
export const weather = (location = "toronto") =>
  request<WeatherCurrentResponse>(
    `/api/weather/current?location=${encodeURIComponent(location)}`,
  );
export const integrations = () =>
  request<IntegrationsResponse>("/api/integrations");
