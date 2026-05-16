import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";

import type { DriveTruthSyncService } from "./drive-sync.js";
import type { MemoryRollupService } from "./rollup.js";
import type { SessionSummarizerService } from "./summarizer.js";

/**
 * In-process scheduler for memory background tasks (ADR-0024).
 *
 * Three configurable intervals: Drive truth/diary sync, episodic
 * rollup, and rolling session summaries. Each is opt-in via env
 * var (default `0` = disabled). The scheduler is lifecycle-bound
 * to the Fastify server's `onClose` hook — there is no out-of-
 * process worker.
 *
 * Hard rules:
 *   - Overlapping passes are skipped (one in-flight task per
 *     interval). The audit log records the skip explicitly.
 *   - Every successful pass and every error appends an audit entry
 *     under `waz.memory.scheduler.tick` so the timeline is greppable.
 *   - This is the ONLY auto-running background worker authorised so
 *     far. Root CLAUDE.md §12 is amended in this ADR to permit it.
 *   - The scheduler never embeds external state — every wrapped
 *     service is read-only against third parties (Drive sync) or
 *     local-only (rollup, summarizer).
 */

const ACTOR = "backend.services.memory.scheduler";

export interface SchedulerConfig {
  driveSyncIntervalMinutes: number;
  driveSyncAtBoot: boolean;
  rollupIntervalMinutes: number;
  sessionSummaryIntervalMinutes: number;
  startupDelayMs: number;
}

export interface SchedulerLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

interface IntervalHandle {
  name: string;
  timer: NodeJS.Timeout;
}

interface InFlight {
  drive: boolean;
  rollup: boolean;
  summary: boolean;
}

const noopLogger: SchedulerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class MemoryScheduler {
  private startupTimer: NodeJS.Timeout | null = null;
  private intervals: IntervalHandle[] = [];
  private inFlight: InFlight = { drive: false, rollup: false, summary: false };
  private started = false;
  private stopped = false;

  constructor(
    private readonly driveSync: DriveTruthSyncService,
    private readonly rollup: MemoryRollupService,
    private readonly summarizer: SessionSummarizerService,
    private readonly audit: AuditLog,
    private readonly config: SchedulerConfig,
    private readonly log: SchedulerLogger = noopLogger,
  ) {}

  /** Begin scheduling. Idempotent: subsequent calls no-op. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.allow("waz.memory.scheduler.tick");

    const delay = Math.max(0, this.config.startupDelayMs);
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      if (this.config.driveSyncAtBoot && this.config.driveSyncIntervalMinutes >= 0) {
        void this.tickDriveSync();
      }
      this.scheduleInterval("drive-sync", this.config.driveSyncIntervalMinutes, () =>
        this.tickDriveSync(),
      );
      this.scheduleInterval("rollup", this.config.rollupIntervalMinutes, () =>
        this.tickRollup(),
      );
      this.scheduleInterval(
        "session-summary",
        this.config.sessionSummaryIntervalMinutes,
        () => this.tickSessionSummary(),
      );

      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler",
        outcome: "success",
        detail: {
          op: "start",
          driveSyncIntervalMinutes: this.config.driveSyncIntervalMinutes,
          rollupIntervalMinutes: this.config.rollupIntervalMinutes,
          sessionSummaryIntervalMinutes: this.config.sessionSummaryIntervalMinutes,
          driveSyncAtBoot: this.config.driveSyncAtBoot,
        },
      });
      this.log.info(
        {
          intervals: this.intervals.map((i) => i.name),
        },
        "memory.scheduler.start",
      );
    }, delay);
    // The startup timer may extend past server close in tests;
    // unref so it never holds the process open by itself.
    this.startupTimer.unref?.();
  }

  /** Stop every running timer. Idempotent. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = null;
    for (const i of this.intervals) clearInterval(i.timer);
    this.intervals = [];
  }

  private scheduleInterval(name: string, minutes: number, fn: () => Promise<void>): void {
    if (minutes <= 0) return;
    const ms = minutes * 60_000;
    const timer = setInterval(() => {
      void fn();
    }, ms);
    timer.unref?.();
    this.intervals.push({ name, timer });
  }

  private async tickDriveSync(): Promise<void> {
    if (this.inFlight.drive) {
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:drive-sync",
        outcome: "denied",
        detail: { op: "skip", reason: "in-flight" },
      });
      return;
    }
    this.inFlight.drive = true;
    const start = Date.now();
    try {
      const out = await this.driveSync.sync();
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:drive-sync",
        outcome: "success",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          recordsTouched: out.recordsTouched,
          folders: out.folders.map((f) => ({ kind: f.kind, state: f.state })),
        },
      });
    } catch (err) {
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:drive-sync",
        outcome: "failure",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          reason: err instanceof Error ? err.message.slice(0, 240) : "unknown",
        },
      });
      this.log.error({ err }, "memory.scheduler.drive-sync.failed");
    } finally {
      this.inFlight.drive = false;
    }
  }

  private async tickRollup(): Promise<void> {
    if (this.inFlight.rollup) return;
    this.inFlight.rollup = true;
    const start = Date.now();
    try {
      const out = await this.rollup.run();
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:rollup",
        outcome: "success",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          candidates: out.candidates,
          promoted: out.promoted,
          refreshed: out.refreshed,
        },
      });
    } catch (err) {
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:rollup",
        outcome: "failure",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          reason: err instanceof Error ? err.message.slice(0, 240) : "unknown",
        },
      });
      this.log.error({ err }, "memory.scheduler.rollup.failed");
    } finally {
      this.inFlight.rollup = false;
    }
  }

  private async tickSessionSummary(): Promise<void> {
    if (this.inFlight.summary) return;
    this.inFlight.summary = true;
    const start = Date.now();
    try {
      const results = await this.summarizer.refreshRecent(5);
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:session-summary",
        outcome: "success",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          refreshed: results.length,
          usedLlm: results.filter((r) => r.usedLlm).length,
        },
      });
    } catch (err) {
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        riskClass: "low",
        reversibility: "reversible",
        target: "memory:scheduler:session-summary",
        outcome: "failure",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          reason: err instanceof Error ? err.message.slice(0, 240) : "unknown",
        },
      });
      this.log.error({ err }, "memory.scheduler.session-summary.failed");
    } finally {
      this.inFlight.summary = false;
    }
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`scheduler action no longer authorized: ${actionClass}`);
    }
  }
}
