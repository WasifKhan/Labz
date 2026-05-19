import type {
  HealthActivityResponse,
  HealthHeartRateResponse,
  HealthProviderStatus,
  HealthSleepResponse,
  HealthSummaryResponse,
  HealthWorkoutsResponse,
} from "@labz/contracts";

import { request } from "./_client";

// `healthMetrics` (not `health`) to avoid colliding with
// `api.health()` — the liveness probe at GET /health that the
// root App polls.
export const healthMetrics = {
  status: () => request<HealthProviderStatus>("/api/health/provider-status"),
  summary: () => request<HealthSummaryResponse>("/api/health/summary"),
  sleep: () => request<HealthSleepResponse>("/api/health/sleep"),
  heartRate: () => request<HealthHeartRateResponse>("/api/health/heart-rate"),
  activity: () => request<HealthActivityResponse>("/api/health/activity"),
  workouts: (limit?: number) =>
    request<HealthWorkoutsResponse>(
      `/api/health/workouts${limit ? `?limit=${limit}` : ""}`,
    ),
};
