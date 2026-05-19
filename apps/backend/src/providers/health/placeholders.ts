import type {
  HealthPermissionState,
  HealthProviderId,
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
 * Placeholder real-provider implementations for the supported
 * wearables. They satisfy the `HealthProvider` interface so the
 * service layer can swap to them once Labeeb authorises the
 * integration, but every method returns empty results and the
 * `describeState` note explains the next step.
 *
 * Concrete wire formats are intentionally deferred — health data is
 * sensitive and adding live reads without an ADR would violate
 * root CLAUDE.md §5. Each placeholder lives behind a configured
 * client id / secret stub so the env plumbing is already correct
 * for the future authorised slice.
 */

interface OAuthProviderConfig extends HealthProviderBaseConfig {
  clientId: string | null;
  clientSecret: string | null;
}

interface BridgeProviderConfig extends HealthProviderBaseConfig {
  bridgeUrl: string | null;
}

abstract class StubProvider implements HealthProvider {
  abstract readonly id: HealthProviderId;
  abstract readonly displayName: string;
  abstract describeState(): Promise<{ ok: boolean; note: string }>;

  async listPermissions(): Promise<HealthPermissionState[]> {
    return [
      perm("heart-rate.read", "Heart rate", false, "Provider not yet authorised."),
      perm("sleep.read", "Sleep stages", false, "Provider not yet authorised."),
      perm("activity.read", "Activity", false, "Provider not yet authorised."),
      perm("workouts.read", "Workouts", false, "Provider not yet authorised."),
      perm("body.read", "Body metrics", false, "Provider not yet authorised."),
    ];
  }
  async getHeartRate(): Promise<HeartRateMetricWithSamples> {
    return { metric: null, samples: [] };
  }
  async getSleep(): Promise<SleepWithHistory> {
    return { sleep: null, history: [] };
  }
  async getActivity(): Promise<ActivityWithDaily> {
    return { activity: null, daily: [] };
  }
  async getWorkouts(_limit: number): Promise<WorkoutSummary[]> {
    return [];
  }
  async getSummary(): Promise<HealthSummary | null> {
    return null;
  }
}

export class AppleHealthProvider extends StubProvider {
  readonly id = "apple-health" as const;
  readonly displayName = "Apple Health";
  constructor(private readonly cfg: BridgeProviderConfig) {
    super();
  }
  async describeState() {
    return {
      ok: false,
      note: this.cfg.bridgeUrl
        ? "Apple Health bridge URL set but pairing/import not implemented in this slice."
        : "Apple Health needs a HealthKit-export bridge (APPLE_HEALTH_BRIDGE_URL).",
    };
  }
}

export class GoogleFitProvider extends StubProvider {
  readonly id = "google-fit" as const;
  readonly displayName = "Google Fit / Health Connect";
  constructor(private readonly cfg: OAuthProviderConfig) {
    super();
  }
  async describeState() {
    const configured = Boolean(this.cfg.clientId && this.cfg.clientSecret);
    return {
      ok: false,
      note: configured
        ? "Google Fit credentials present; OAuth handshake not implemented in this slice."
        : "Set GOOGLE_FIT_CLIENT_ID and GOOGLE_FIT_CLIENT_SECRET to enable Google Fit.",
    };
  }
}

export class FitbitProvider extends StubProvider {
  readonly id = "fitbit" as const;
  readonly displayName = "Fitbit";
  constructor(private readonly cfg: OAuthProviderConfig) {
    super();
  }
  async describeState() {
    const configured = Boolean(this.cfg.clientId && this.cfg.clientSecret);
    return {
      ok: false,
      note: configured
        ? "Fitbit credentials present; OAuth handshake not implemented in this slice."
        : "Set FITBIT_CLIENT_ID and FITBIT_CLIENT_SECRET to enable Fitbit.",
    };
  }
}

export class OuraProvider extends StubProvider {
  readonly id = "oura" as const;
  readonly displayName = "Oura";
  constructor(private readonly cfg: OAuthProviderConfig) {
    super();
  }
  async describeState() {
    const configured = Boolean(this.cfg.clientId && this.cfg.clientSecret);
    return {
      ok: false,
      note: configured
        ? "Oura credentials present; OAuth handshake not implemented in this slice."
        : "Set OURA_CLIENT_ID and OURA_CLIENT_SECRET to enable Oura.",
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
