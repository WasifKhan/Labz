import type {
  HealthActivityResponse,
  HealthHeartRateResponse,
  HealthProviderId,
  HealthProviderStatus,
  HealthSleepResponse,
  HealthSummaryResponse,
  HealthWorkoutsResponse,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ForbiddenError } from "../errors.js";
import {
  AppleHealthProvider,
  FitbitProvider,
  GoogleFitProvider,
  MockHealthProvider,
  OuraProvider,
  type HealthProvider,
} from "../providers/health/index.js";

import type { AuditLog } from "./audit.js";
import { authorize, type Principal } from "./permissions.js";

const WORKOUTS_HARD_CAP = 20;

/**
 * Health service. All reads are low-risk and audit-logged, but
 * health metrics are sensitive memory and MUST NOT be persisted
 * outside per-request scope without an explicit durable-memory
 * entry from the Personal Context agent.
 *
 * No method writes back to a provider. No diagnoses, no medical
 * claims — just metrics and trends.
 */
export class HealthService {
  private readonly provider: HealthProvider | null;
  private lastSyncAt: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    overrides: { provider?: HealthProvider } = {},
  ) {
    if (overrides.provider !== undefined) {
      this.provider = overrides.provider;
      return;
    }
    // Tolerate test fixtures that pre-date the health config section.
    const cfg = config.health ?? {
      provider: "none" as const,
      timeoutMs: 10_000,
      appleHealth: { bridgeUrl: null },
      googleFit: { configured: false, clientId: null, clientSecret: null },
      fitbit: { configured: false, clientId: null, clientSecret: null },
      oura: { configured: false, clientId: null, clientSecret: null },
    };
    const base = { timeoutMs: cfg.timeoutMs };
    switch (cfg.provider) {
      case "mock":
        this.provider = new MockHealthProvider(base);
        return;
      case "apple-health":
        this.provider = new AppleHealthProvider({
          ...base,
          bridgeUrl: cfg.appleHealth.bridgeUrl,
        });
        return;
      case "google-fit":
        this.provider = new GoogleFitProvider({
          ...base,
          clientId: cfg.googleFit.clientId,
          clientSecret: cfg.googleFit.clientSecret,
        });
        return;
      case "fitbit":
        this.provider = new FitbitProvider({
          ...base,
          clientId: cfg.fitbit.clientId,
          clientSecret: cfg.fitbit.clientSecret,
        });
        return;
      case "oura":
        this.provider = new OuraProvider({
          ...base,
          clientId: cfg.oura.clientId,
          clientSecret: cfg.oura.clientSecret,
        });
        return;
      default:
        this.provider = null;
    }
  }

  isConfigured(): boolean {
    return this.provider !== null;
  }

  providerId(): HealthProviderId {
    return this.provider?.id ?? "none";
  }

  async status(): Promise<HealthProviderStatus> {
    this.allow("health.status.read");
    return this.describeStatus();
  }

  async summary(): Promise<HealthSummaryResponse> {
    this.allow("health.summary.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      this.note("health.summary.read", "not-configured", { provider: "none" });
      return { status, summary: null, timestamp: now() };
    }
    try {
      const summary = await this.provider.getSummary();
      this.markSync();
      this.note("health.summary.read", "ok", { provider: this.provider.id });
      return { status, summary, timestamp: now() };
    } catch (err) {
      this.note("health.summary.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, summary: null, timestamp: now() };
    }
  }

  async sleep(): Promise<HealthSleepResponse> {
    this.allow("health.sleep.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      return { status, sleep: null, history: [], timestamp: now() };
    }
    try {
      const result = await this.provider.getSleep();
      this.markSync();
      this.note("health.sleep.read", "ok", { provider: this.provider.id });
      return { status, ...result, timestamp: now() };
    } catch (err) {
      this.note("health.sleep.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, sleep: null, history: [], timestamp: now() };
    }
  }

  async heartRate(): Promise<HealthHeartRateResponse> {
    this.allow("health.heart-rate.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      return { status, metric: null, samples: [], timestamp: now() };
    }
    try {
      const result = await this.provider.getHeartRate();
      this.markSync();
      this.note("health.heart-rate.read", "ok", { provider: this.provider.id });
      return { status, ...result, timestamp: now() };
    } catch (err) {
      this.note("health.heart-rate.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, metric: null, samples: [], timestamp: now() };
    }
  }

  async activity(): Promise<HealthActivityResponse> {
    this.allow("health.activity.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      return { status, activity: null, daily: [], timestamp: now() };
    }
    try {
      const result = await this.provider.getActivity();
      this.markSync();
      this.note("health.activity.read", "ok", { provider: this.provider.id });
      return { status, ...result, timestamp: now() };
    } catch (err) {
      this.note("health.activity.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, activity: null, daily: [], timestamp: now() };
    }
  }

  async workouts(limit: number): Promise<HealthWorkoutsResponse> {
    this.allow("health.workouts.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      return { status, workouts: [], timestamp: now() };
    }
    const clamped = Math.max(1, Math.min(limit, WORKOUTS_HARD_CAP));
    try {
      const workouts = await this.provider.getWorkouts(clamped);
      this.markSync();
      this.note("health.workouts.read", "ok", {
        provider: this.provider.id,
        count: workouts.length,
      });
      return { status, workouts, timestamp: now() };
    } catch (err) {
      this.note("health.workouts.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, workouts: [], timestamp: now() };
    }
  }

  // ---- Internal -------------------------------------------------------

  private allow(actionClass: string): void {
    const principal: Principal = { kind: "user", id: "wasif" };
    const outcome = authorize(principal, actionClass);
    if (outcome.decision !== "allow") {
      throw new ForbiddenError(outcome.reason ?? "Action denied.", {
        actionClass,
        decision: outcome.decision,
      });
    }
  }

  private async describeStatus(): Promise<HealthProviderStatus> {
    if (!this.provider) {
      return {
        provider: "none",
        displayName: "No health provider",
        connected: false,
        lastSyncAt: null,
        permissions: [],
        note:
          "Set WAZ_HEALTH_PROVIDER (mock | apple-health | google-fit | fitbit | oura) to enable.",
      };
    }
    const state = await this.provider.describeState();
    const permissions = await this.provider.listPermissions();
    return {
      provider: this.provider.id,
      displayName: this.provider.displayName,
      connected: state.ok,
      lastSyncAt: this.lastSyncAt,
      permissions,
      note: state.note,
    };
  }

  private markSync(): void {
    this.lastSyncAt = now();
  }

  private note(
    actionClass: string,
    outcome: "ok" | "error" | "not-configured",
    detail: Record<string, unknown>,
  ): void {
    this.audit.append({
      actor: "user:wasif",
      actionClass,
      riskClass: "low",
      reversibility: "reversible",
      target: `health:${this.provider?.id ?? "none"}`,
      outcome: outcome === "ok" ? "success" : "failure",
      detail,
    });
  }
}

function now(): string {
  return new Date().toISOString();
}

function safeReason(err: unknown): string {
  if (err instanceof Error) {
    const m = err.message;
    if (m.length > 200) return `${m.slice(0, 200)}…`;
    return m;
  }
  return "unknown error";
}
