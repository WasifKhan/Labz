import type {
  ActivitySummary,
  HealthPermissionState,
  HealthSummary,
  WorkoutSummary,
} from "@labz/contracts";

import type {
  ActivityWithDaily,
  HealthProvider,
  HealthProviderBaseConfig,
  HeartRateMetricWithSamples,
  SleepWithHistory,
} from "./types.js";

/**
 * In-process health provider for local development and tests.
 * Returns clearly-invented data so the UI can exercise the success
 * path without ever touching a real wearable. The service-layer
 * status surface labels this state as test-mode.
 */
export class MockHealthProvider implements HealthProvider {
  readonly id = "mock" as const;
  readonly displayName = "Labz Mock Health";

  constructor(_cfg: HealthProviderBaseConfig) {}

  async describeState() {
    return {
      ok: true,
      note: "Mock health provider — INVENTED fixtures, never a real wearable.",
    };
  }

  async listPermissions(): Promise<HealthPermissionState[]> {
    return [
      perm("heart-rate.read", "Heart rate", true, "Mock fixture only."),
      perm("sleep.read", "Sleep stages", true, "Mock fixture only."),
      perm("activity.read", "Activity (steps, calories)", true, "Mock fixture only."),
      perm("workouts.read", "Workouts", true, "Mock fixture only."),
      perm("body.read", "Body metrics", false, "Not enabled in mock fixture."),
    ];
  }

  async getHeartRate(): Promise<HeartRateMetricWithSamples> {
    const now = Date.now();
    const samples = Array.from({ length: 12 }, (_, i) => ({
      at: new Date(now - (11 - i) * 5 * 60_000).toISOString(),
      bpm: 64 + Math.round(Math.sin(i / 1.7) * 8 + Math.cos(i / 3) * 4),
    }));
    return {
      metric: {
        current: samples[samples.length - 1]?.bpm ?? 68,
        restingBpm: 58,
        averageBpm: 71,
        hrvMs: 48,
        asOf: new Date(now).toISOString(),
      },
      samples,
    };
  }

  async getSleep(): Promise<SleepWithHistory> {
    const last = sleepRecord(7, 53, 488); // 8h 8m total
    const history = [
      sleepRecord(8, 60, 432),
      sleepRecord(9, 38, 451),
      sleepRecord(10, 71, 502),
      sleepRecord(11, 49, 410),
      sleepRecord(12, 81, 537),
      sleepRecord(13, 44, 398),
    ];
    return { sleep: last, history };
  }

  async getActivity(): Promise<ActivityWithDaily> {
    const today: ActivitySummary = {
      steps: 7423,
      activeKcal: 412,
      distanceMeters: 5520,
      activeMinutes: 38,
      asOf: new Date().toISOString(),
    };
    const daily = Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      return {
        date: d.toISOString().slice(0, 10),
        steps: 6500 + Math.round(Math.sin(i * 1.3) * 2400 + 800),
        activeKcal: 360 + Math.round(Math.cos(i * 0.9) * 80 + 60),
      };
    });
    return { activity: today, daily };
  }

  async getWorkouts(limit: number): Promise<WorkoutSummary[]> {
    const items: WorkoutSummary[] = [
      {
        id: "mock-w-1",
        kind: "run",
        startedAt: hoursAgo(8),
        durationMinutes: 32,
        activeKcal: 311,
        averageBpm: 152,
        distanceMeters: 5400,
      },
      {
        id: "mock-w-2",
        kind: "strength",
        startedAt: daysAgo(1, 18),
        durationMinutes: 48,
        activeKcal: 268,
        averageBpm: 119,
        distanceMeters: null,
      },
      {
        id: "mock-w-3",
        kind: "ride",
        startedAt: daysAgo(2, 7),
        durationMinutes: 64,
        activeKcal: 502,
        averageBpm: 138,
        distanceMeters: 22300,
      },
    ];
    return items.slice(0, Math.max(1, Math.min(limit, 10)));
  }

  async getSummary(): Promise<HealthSummary | null> {
    const hr = await this.getHeartRate();
    const sl = await this.getSleep();
    const ac = await this.getActivity();
    return {
      heart: hr.metric,
      sleep: sl.sleep,
      activity: ac.activity,
      highlight:
        sl.sleep && sl.sleep.qualityScore && sl.sleep.qualityScore >= 80
          ? "Sleep score above your weekly baseline."
          : "Steady week.",
    };
  }
}

function perm(
  id: HealthPermissionState["id"],
  label: string,
  granted: boolean,
  reason: string,
): HealthPermissionState {
  return { id, label, granted, reason };
}

function sleepRecord(
  endedHoursAgo: number,
  qualityScore: number,
  totalMinutes: number,
) {
  const end = new Date(Date.now() - endedHoursAgo * 60 * 60_000);
  const start = new Date(end.getTime() - totalMinutes * 60_000);
  // Roughly 5% awake, 50% light, 25% deep, 20% REM.
  const stages = [
    { stage: "awake" as const, minutes: Math.round(totalMinutes * 0.05) },
    { stage: "light" as const, minutes: Math.round(totalMinutes * 0.5) },
    { stage: "deep" as const, minutes: Math.round(totalMinutes * 0.25) },
    { stage: "rem" as const, minutes: Math.round(totalMinutes * 0.2) },
  ];
  return {
    totalMinutes,
    qualityScore,
    stages,
    startedAt: start.toISOString(),
    endedAt: end.toISOString(),
  };
}

function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 60 * 60_000).toISOString();
}

function daysAgo(d: number, hourOfDay: number): string {
  const t = new Date();
  t.setDate(t.getDate() - d);
  t.setHours(hourOfDay, 0, 0, 0);
  return t.toISOString();
}
