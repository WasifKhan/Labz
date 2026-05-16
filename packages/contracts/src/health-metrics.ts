// ---------- Health / smartwatch ---------------------------------------
//
// Generic health-metrics surface (no device-specific assumptions).
// All values are read-only and treated as sensitive: the summary
// avoids leaking precise values until the user opens the detail
// panel. There are no medical claims — metrics + trends only.

export type HealthProviderId =
  | "mock"
  | "apple-health"
  | "google-fit"
  | "fitbit"
  | "garmin"
  | "oura"
  | "none";

export type HealthPermissionId =
  | "heart-rate.read"
  | "sleep.read"
  | "activity.read"
  | "workouts.read"
  | "body.read";

export interface HealthPermissionState {
  id: HealthPermissionId;
  label: string;
  granted: boolean;
  reason: string;
}

export interface HealthProviderStatus {
  provider: HealthProviderId;
  displayName: string;
  connected: boolean;
  lastSyncAt: string | null;
  permissions: HealthPermissionState[];
  note: string;
}

export interface HeartRateMetric {
  current: number | null;
  restingBpm: number | null;
  averageBpm: number | null;
  /** HRV (RMSSD ms) when supported. */
  hrvMs: number | null;
  asOf: string | null;
}

export type SleepStage = "awake" | "light" | "deep" | "rem";

export interface SleepStageBreakdown {
  stage: SleepStage;
  minutes: number;
}

export interface SleepSummary {
  totalMinutes: number;
  /** 0-100 quality / readiness score when supported. */
  qualityScore: number | null;
  stages: SleepStageBreakdown[];
  startedAt: string | null;
  endedAt: string | null;
}

export interface ActivitySummary {
  steps: number;
  /** Active energy burned, kcal. */
  activeKcal: number | null;
  /** Distance walked/run, meters. */
  distanceMeters: number | null;
  activeMinutes: number | null;
  asOf: string | null;
}

export interface WorkoutSummary {
  id: string;
  kind: string;
  startedAt: string;
  durationMinutes: number;
  activeKcal: number | null;
  averageBpm: number | null;
  distanceMeters: number | null;
}

export interface HealthSummary {
  heart: HeartRateMetric | null;
  sleep: SleepSummary | null;
  activity: ActivitySummary | null;
  /** Optional non-medical headline. */
  highlight: string | null;
}

export interface HealthSummaryResponse {
  status: HealthProviderStatus;
  summary: HealthSummary | null;
  timestamp: string;
}

export interface HealthSleepResponse {
  status: HealthProviderStatus;
  sleep: SleepSummary | null;
  /** Trailing-week summaries (most-recent first). */
  history: SleepSummary[];
  timestamp: string;
}

export interface HealthHeartRateResponse {
  status: HealthProviderStatus;
  metric: HeartRateMetric | null;
  /** Recent samples for sparkline rendering. */
  samples: Array<{ at: string; bpm: number }>;
  timestamp: string;
}

export interface HealthActivityResponse {
  status: HealthProviderStatus;
  activity: ActivitySummary | null;
  daily: Array<{ date: string; steps: number; activeKcal: number | null }>;
  timestamp: string;
}

export interface HealthWorkoutsResponse {
  status: HealthProviderStatus;
  workouts: WorkoutSummary[];
  timestamp: string;
}

