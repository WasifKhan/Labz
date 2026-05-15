import { randomUUID } from "node:crypto";

import type { CanonicalJob, DismissedJob } from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";

import type { CanonicalJobRepository } from "./canonical.js";

/**
 * Durable "not interested" repository (ADR-0013).
 *
 * Invariants:
 *
 *   1. At most one active dismissal per canonical_job_id, enforced by
 *      `UNIQUE(canonical_job_id)`. Re-dismissing is idempotent — the
 *      existing row's `dismissed_at` is refreshed.
 *
 *   2. Cross-board dedup is shared with the applied-jobs path via the
 *      mirrored `canonical_hash`: when a previously-dismissed canonical
 *      job collapses into a new canonical row under a different id
 *      (fixture rotation, primary-source change), the hash join
 *      suppresses the resurfaced row from the available feed too. The
 *      caller is responsible for migrating the dismissal across id
 *      boundaries explicitly via `markDismissedByHash` (currently the
 *      `liveCanonicalJobIds` filter handles it at read time).
 *
 *   3. Restore is a hard delete. The audit log holds the history of
 *      dismiss → restore events; we do not keep a soft-deleted dismissal
 *      row alongside an active canonical record (that would re-hide the
 *      job on the next read). The history view reconstructs prior
 *      dismissals from the audit log when needed.
 */

interface DismissedRow {
  id: string;
  canonical_job_id: string;
  canonical_hash: string;
  reason: string | null;
  snapshot_json: string;
  dismissed_at: string;
}

interface DismissedSnapshot {
  title: string;
  company: string;
  location: string;
  primaryUrl: string;
}

export interface DismissOptions {
  /** Operator-supplied free-form reason. Bounded to 280 chars by the route. */
  reason?: string | null;
}

export class DismissedJobsRepository {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly canonical: CanonicalJobRepository,
  ) {}

  /**
   * Mark a canonical job as dismissed. Idempotent: re-dismissing
   * updates `dismissed_at` and `reason` instead of erroring.
   */
  dismiss(canonical: CanonicalJob, opts: DismissOptions = {}): DismissedJob {
    const now = new Date().toISOString();
    const snapshot: DismissedSnapshot = {
      title: canonical.title,
      company: canonical.company,
      location: canonical.location,
      primaryUrl: canonical.primaryUrl,
    };
    const reason = normaliseReason(opts.reason);
    const existing = this.findByCanonical(canonical.id);
    if (existing) {
      this.db
        .prepare<[string | null, string, string, string]>(
          `UPDATE dismissed_jobs
             SET reason = ?, snapshot_json = ?, dismissed_at = ?
           WHERE canonical_job_id = ?`,
        )
        .run(reason, JSON.stringify(snapshot), now, canonical.id);
    } else {
      const id = `dj-${randomUUID()}`;
      this.db
        .prepare<[string, string, string, string | null, string, string]>(
          `INSERT INTO dismissed_jobs (
            id, canonical_job_id, canonical_hash, reason, snapshot_json, dismissed_at
          ) VALUES (?,?,?,?,?,?)`,
        )
        .run(
          id,
          canonical.id,
          canonical.canonicalHash,
          reason,
          JSON.stringify(snapshot),
          now,
        );
    }
    return this.findByCanonical(canonical.id)!;
  }

  /**
   * Restore a previously-dismissed canonical job. Returns true iff a
   * dismissal row was removed.
   */
  restore(canonicalJobId: string): boolean {
    const res = this.db
      .prepare<[string]>("DELETE FROM dismissed_jobs WHERE canonical_job_id = ?")
      .run(canonicalJobId);
    return res.changes > 0;
  }

  /** Canonical-job ids currently dismissed. Used to filter the feed. */
  dismissedCanonicalJobIds(): Set<string> {
    const rows = this.db
      .prepare<[], { canonical_job_id: string }>(
        "SELECT canonical_job_id FROM dismissed_jobs",
      )
      .all();
    return new Set(rows.map((r) => r.canonical_job_id));
  }

  /**
   * Canonical-hash set for cross-source dedup. A re-discovered job
   * (different id, same identity) is filtered by hash so the
   * dismissal survives a canonical_jobs row rebuild.
   */
  dismissedCanonicalHashes(): Set<string> {
    const rows = this.db
      .prepare<[], { canonical_hash: string }>(
        "SELECT canonical_hash FROM dismissed_jobs",
      )
      .all();
    return new Set(rows.map((r) => r.canonical_hash));
  }

  /**
   * List every active dismissal, most recent first. The materialised
   * `canonicalJob` is best-effort: when the original canonical row
   * has been pruned (e.g. provider stopped surfacing it), the
   * dismissed-row snapshot stands in via `canonicalJobSnapshot`.
   */
  listAll(): DismissedJob[] {
    const rows = this.db
      .prepare<[], DismissedRow>(
        "SELECT * FROM dismissed_jobs ORDER BY dismissed_at DESC",
      )
      .all();
    return rows.map((r) => this.materialise(r));
  }

  findByCanonical(canonicalJobId: string): DismissedJob | null {
    const row = this.db
      .prepare<[string], DismissedRow>(
        "SELECT * FROM dismissed_jobs WHERE canonical_job_id = ?",
      )
      .get(canonicalJobId);
    return row ? this.materialise(row) : null;
  }

  private materialise(row: DismissedRow): DismissedJob {
    const snapshot = JSON.parse(row.snapshot_json) as DismissedSnapshot;
    const canonical = this.canonical.read(row.canonical_job_id);
    return {
      id: row.id,
      canonicalJobId: row.canonical_job_id,
      canonicalHash: row.canonical_hash,
      canonicalJob: canonical,
      snapshot: {
        title: snapshot.title,
        company: snapshot.company,
        location: snapshot.location,
        primaryUrl: snapshot.primaryUrl,
      },
      reason: row.reason,
      dismissedAt: row.dismissed_at,
    };
  }
}

function normaliseReason(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, 280);
}
