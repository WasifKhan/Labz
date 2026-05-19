// Unified `MemoryTask` interface (ADR-0035).
//
// The in-process memory scheduler used to hard-code three positional
// services (drive-sync, rollup, session-summary). ADR-0035 widens the
// roster to five (drive-sync, gmail-sync, rollup, summarizer,
// embed-backfill) and replaces the positional constructor with a
// uniform task registry. This file defines the structural seam.
//
// Hard rules (ADR-0035 §4) enforced by every implementer:
//   - `run(ctx)` is read-only against third parties OR strictly
//     local-only. No external mutation.
//   - The returned outcome carries metadata only — counts, ids,
//     latencies, error categories. Never user content.
//   - Per-record errors are swallowed inside `run()`; a thrown error
//     escapes only when the entire pass failed and is rendered as an
//     `outcome: "failure"` audit entry by the scheduler.

import type { AuditLog } from "../audit.js";

import type { BackgroundLogger } from "./_logger.js";

/**
 * Per-tick context handed to a `MemoryTask`. Carries only seams the
 * scheduler itself owns — never task-specific dependencies. Each
 * concrete task is constructed with its own collaborators and
 * captures them in a closure / class field.
 */
export interface MemoryTaskContext {
  /** Wall-clock start of the tick. Used for latency reporting. */
  readonly startedAtMs: number;
  /** Shared audit handle. Tasks rarely append directly — the scheduler
   *  wraps every tick in a `labz.memory.scheduler.tick` audit entry — but
   *  some tasks (drive-sync, gmail-sync) also append their own
   *  domain-specific entries today; passing this through keeps that
   *  contract stable. */
  readonly audit: AuditLog;
  /** Background logger seam. */
  readonly log: BackgroundLogger;
}

/**
 * Outcome metadata folded into the scheduler's audit entry. Tasks
 * MUST keep the bag free of user content — counts, ids, durations,
 * and short error category strings only.
 */
export type MemoryTaskOutcome = Readonly<Record<string, unknown>>;

/**
 * Unified scheduled-memory-task contract (ADR-0035).
 */
export interface MemoryTask {
  /** Stable, lowercase, hyphenated id. Used as the audit target
   *  suffix (`memory:scheduler:<name>`). Must be unique within the
   *  registry. */
  readonly name: string;
  /** Env var name controlling cadence (minutes). Default `0` =
   *  disabled. The scheduler reads the resolved value from
   *  `SchedulerConfig` — this is the *key* the operator overrides. */
  readonly intervalEnvKey: string;
  /** One pass. Returns metadata for the scheduler audit entry. */
  run(ctx: MemoryTaskContext): Promise<MemoryTaskOutcome>;
}
