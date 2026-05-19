import type {
  ActivitySummary,
  HealthPermissionState,
  HealthProviderId,
  HealthSummary,
  HeartRateMetric,
  SleepSummary,
  WorkoutSummary,
} from "@labz/contracts";

/**
 * Common interface implemented by every health provider (Apple
 * Health, Google Fit / Health Connect, Fitbit, Garmin, Oura, the
 * mock provider). The backend never reaches into provider HTTP
 * details — it goes through `services/health.ts`, which owns audit,
 * permissioning, and shape minimisation.
 *
 * Hard rules implementers MUST honour (root CLAUDE.md §5, ADR-0007):
 *
 * 1. **Sensitive by default.** Health data is sensitive memory.
 *    Implementations MUST NOT cache raw values outside the
 *    per-request scope; long-term retention requires an explicit
 *    durable-memory entry decided by the Personal Context agent.
 * 2. **No medical claims.** Map provider data into the typed
 *    contract shapes verbatim. Do not synthesise diagnoses,
 *    "should sleep more" advisories, or risk scores.
 * 3. **Read-only.** No method writes back to the provider.
 * 4. **Polite fetches.** A single request, short timeout, no
 *    retries. The service layer decides whether to fall back.
 */
export interface HealthProvider {
  readonly id: HealthProviderId;
  readonly displayName: string;

  describeState(): Promise<{ ok: boolean; note: string }>;

  listPermissions(): Promise<HealthPermissionState[]>;

  getHeartRate(): Promise<HeartRateMetricWithSamples>;
  getSleep(): Promise<SleepWithHistory>;
  getActivity(): Promise<ActivityWithDaily>;
  getWorkouts(limit: number): Promise<WorkoutSummary[]>;
  getSummary(): Promise<HealthSummary | null>;
}

export interface HealthProviderBaseConfig {
  /** Per-request timeout in ms. */
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export interface HeartRateMetricWithSamples {
  metric: HeartRateMetric | null;
  samples: Array<{ at: string; bpm: number }>;
}

export interface SleepWithHistory {
  sleep: SleepSummary | null;
  history: SleepSummary[];
}

export interface ActivityWithDaily {
  activity: ActivitySummary | null;
  daily: Array<{ date: string; steps: number; activeKcal: number | null }>;
}
