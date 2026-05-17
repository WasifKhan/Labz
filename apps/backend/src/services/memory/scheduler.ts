import type { AuditLog } from "../audit.js";
import { auditAction, authorize } from "../permissions.js";

import {
  type BackgroundLogger,
  noopBackgroundLogger,
} from "./_logger.js";
import type { MemoryTask, MemoryTaskContext } from "./_task.js";

/**
 * In-process scheduler for memory background tasks (ADR-0024,
 * refactored under ADR-0035 to a uniform `MemoryTask` registry).
 *
 * The scheduler is intentionally dumb: it does not know which
 * services power which task. It iterates a `MemoryTask[]`, reads the
 * task's `intervalEnvKey` against `SchedulerConfig.intervals`, and
 * dispatches `task.run(ctx)` on the configured cadence. Adding a
 * sixth memory task is a registry change, not a scheduler change.
 *
 * Hard rules (inherited from ADR-0024 §"Decision", reaffirmed by
 * ADR-0035 §4):
 *   - Opt-in. `INTERVAL_MINUTES=0` (or unset) means the task is
 *     never scheduled.
 *   - Non-overlapping. A second tick is never spawned while the
 *     first for the same task is in-flight; skips are audit-logged.
 *   - Audit on every tick. Every pass — success, failure, or skip —
 *     appends a `waz.memory.scheduler.tick` entry. Content is never
 *     logged.
 *   - Lifecycle bound. `start()` runs once after Fastify is up;
 *     `stop()` is registered on `onClose`. No timer outlives the
 *     server.
 *   - This is the ONLY auto-running background worker authorised so
 *     far (root `CLAUDE.md` §12, ADR-0024 + ADR-0035). No registered
 *     task may mutate external state.
 */

const ACTOR = "backend.services.memory.scheduler";

export interface SchedulerConfig {
  /** Resolved `intervalEnvKey → minutes` map. The loader translates
   *  env vars into this shape so the scheduler stays env-agnostic.
   *  Tasks whose key is absent here (or whose value is `0`) are
   *  not scheduled. */
  intervals: Readonly<Record<string, number>>;
  /** Run `drive-sync` once on startup regardless of interval.
   *  Preserved verbatim from ADR-0024. */
  driveSyncAtBoot: boolean;
  startupDelayMs: number;
}

/** @deprecated Use `BackgroundLogger` from `./_logger.js` directly. */
export type SchedulerLogger = BackgroundLogger;

interface IntervalHandle {
  name: string;
  timer: NodeJS.Timeout;
}

export class MemoryScheduler {
  private startupTimer: NodeJS.Timeout | null = null;
  private intervals: IntervalHandle[] = [];
  private readonly inFlight = new Set<string>();
  private started = false;
  private stopped = false;

  constructor(
    private readonly tasks: ReadonlyArray<MemoryTask>,
    private readonly audit: AuditLog,
    private readonly config: SchedulerConfig,
    private readonly log: BackgroundLogger = noopBackgroundLogger,
  ) {
    const seen = new Set<string>();
    for (const t of tasks) {
      if (seen.has(t.name)) {
        throw new Error(`MemoryScheduler: duplicate task name "${t.name}"`);
      }
      seen.add(t.name);
    }
  }

  /** Begin scheduling. Idempotent: subsequent calls no-op. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.allow("waz.memory.scheduler.tick");

    const delay = Math.max(0, this.config.startupDelayMs);
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      const driveTask = this.tasks.find((t) => t.name === "drive-sync");
      if (
        this.config.driveSyncAtBoot &&
        driveTask &&
        this.minutesFor(driveTask) >= 0
      ) {
        void this.tickTask(driveTask);
      }
      for (const task of this.tasks) {
        this.scheduleTask(task);
      }

      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        target: "memory:scheduler",
        outcome: "success",
        detail: {
          op: "start",
          tasks: this.tasks.map((t) => ({
            name: t.name,
            intervalEnvKey: t.intervalEnvKey,
            intervalMinutes: this.minutesFor(t),
            scheduled: this.minutesFor(t) > 0,
          })),
          driveSyncAtBoot: this.config.driveSyncAtBoot,
        },
      });
      this.log.info(
        { intervals: this.intervals.map((i) => i.name) },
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

  private scheduleTask(task: MemoryTask): void {
    const minutes = this.minutesFor(task);
    if (minutes <= 0) return;
    const ms = minutes * 60_000;
    const timer = setInterval(() => {
      void this.tickTask(task);
    }, ms);
    timer.unref?.();
    this.intervals.push({ name: task.name, timer });
  }

  private minutesFor(task: MemoryTask): number {
    const raw = this.config.intervals[task.intervalEnvKey];
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
  }

  private async tickTask(task: MemoryTask): Promise<void> {
    if (this.inFlight.has(task.name)) {
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        target: `memory:scheduler:${task.name}`,
        outcome: "denied",
        detail: { op: "skip", reason: "in-flight" },
      });
      return;
    }
    this.inFlight.add(task.name);
    const start = Date.now();
    const ctx: MemoryTaskContext = {
      startedAtMs: start,
      audit: this.audit,
      log: this.log,
    };
    try {
      const outcome = await task.run(ctx);
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        target: `memory:scheduler:${task.name}`,
        outcome: "success",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          ...outcome,
        },
      });
    } catch (err) {
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.scheduler.tick",
        target: `memory:scheduler:${task.name}`,
        outcome: "failure",
        detail: {
          op: "tick",
          latencyMs: Date.now() - start,
          reason: err instanceof Error ? err.message.slice(0, 240) : "unknown",
        },
      });
      this.log.error({ err, task: task.name }, "memory.scheduler.task.failed");
    } finally {
      this.inFlight.delete(task.name);
    }
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`scheduler action no longer authorized: ${actionClass}`);
    }
  }
}
