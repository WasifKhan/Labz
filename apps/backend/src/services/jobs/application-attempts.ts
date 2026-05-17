import { randomUUID } from "node:crypto";

import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationPackageState,
  ApplicationProgressStep,
  ApplicationRecord,
  ApplicationValidationResult,
  CanonicalJob,
  JobApplicationStatus,
} from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";

import type { CanonicalJobRepository } from "./canonical.js";
import { NON_BLOCKING_ATTEMPT_STATES } from "./_constants.js";

/**
 * Durable application-attempt repository.
 *
 * Invariants this repo guarantees at the storage layer:
 *
 *   1. At most ONE non-skipped attempt exists per canonical_job_id —
 *      enforced by `UNIQUE(canonical_job_id)` in schema.sql. Concurrent
 *      apply calls collapse to a single row; the loser gets back the
 *      existing record and surfaces it to the UI as a no-op.
 *
 *   2. Idempotency keys are unique — enforced by
 *      `UNIQUE(idempotency_key)`. Repeated calls with the same key
 *      return the same row.
 *
 *   3. Status transitions are monotonic in user-visible terms:
 *      applying → {applied | needs_user_review | failed}. The
 *      `claim()` method is the only public way to insert a fresh
 *      row, and only callers holding that row may transition it.
 *
 * Together these make the "do not apply twice" requirement a
 * write-time error rather than a UI race.
 */

interface AttemptRow {
  id: string;
  canonical_job_id: string;
  source_provider: string;
  source_external_id: string;
  source_job_id: string;
  state: string;
  package_state: string | null;
  approval_id: string | null;
  resume_ref_json: string | null;
  failure_reason: string | null;
  needs_user_review_reason: string | null;
  prepared_audit_id: string | null;
  last_transition_audit_id: string | null;
  idempotency_key: string | null;
  inputs_json: string;
  provider_preview_json: string;
  job_snapshot_json: string;
  progress_steps_json: string | null;
  validation_json: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface ClaimAttemptInput {
  canonicalJobId: string;
  sourceProvider: string;
  sourceExternalId: string;
  sourceJobId: string;
  package: ApplicationPackage;
  idempotencyKey: string;
  resumeRef: ApplicationDocumentRef | null;
  /** Initial progress trail recorded at claim time. */
  progressSteps?: ApplicationProgressStep[];
}

export interface ClaimResult {
  record: ApplicationRecord;
  created: boolean;
}

export class ApplicationAttemptRepository {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly canonical: CanonicalJobRepository,
  ) {}

  /**
   * Atomic "claim attempt" — insert a fresh row in `applying` state.
   *
   * Wraps the INSERT in a transaction with two short-circuit reads
   * so the common case (existing record for the same canonical job)
   * returns the existing record without raising. If the unique index
   * trips anyway (true concurrent race), we re-read and return the
   * winner. Net result: exactly one durable row regardless of how
   * many concurrent callers click "Apply".
   */
  claim(input: ClaimAttemptInput): ClaimResult {
    const txn = this.db.transaction((i: ClaimAttemptInput): ClaimResult => {
      // 1. Idempotency-key short circuit.
      const byKey = this.findByIdempotencyKey(i.idempotencyKey);
      if (byKey) return { record: byKey, created: false };

      // 2. Canonical-job short circuit.
      const byCanonical = this.findByCanonical(i.canonicalJobId);
      if (byCanonical) return { record: byCanonical, created: false };

      // 3. Insert. Failure to insert under UNIQUE → re-read winner.
      const now = new Date().toISOString();
      const id = `aa-${randomUUID()}`;
      const progressJson = i.progressSteps
        ? JSON.stringify(i.progressSteps)
        : null;
      try {
        this.db
          .prepare<
            [
              string,
              string,
              string,
              string,
              string,
              string,
              string | null,
              string | null,
              string | null,
              string | null,
              string | null,
              string,
              string,
              string,
              string,
              string | null,
              string,
              string,
            ]
          >(
            `INSERT INTO application_attempts (
              id, canonical_job_id, source_provider, source_external_id,
              source_job_id, state, package_state, approval_id,
              resume_ref_json, failure_reason, needs_user_review_reason,
              idempotency_key, inputs_json, provider_preview_json,
              job_snapshot_json, progress_steps_json, created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            id,
            i.canonicalJobId,
            i.sourceProvider,
            i.sourceExternalId,
            i.sourceJobId,
            "applying" satisfies JobApplicationStatus,
            i.package.state,
            null,
            i.resumeRef ? JSON.stringify(i.resumeRef) : null,
            null,
            null,
            i.idempotencyKey,
            JSON.stringify(i.package.inputs),
            JSON.stringify(i.package.providerPreview),
            JSON.stringify(i.package.jobSnapshot),
            progressJson,
            now,
            now,
          );
      } catch (err) {
        // SQLITE_CONSTRAINT_UNIQUE on canonical_job_id or
        // idempotency_key — losing side of a true race. Re-read and
        // return the row the winner inserted.
        const re =
          this.findByIdempotencyKey(i.idempotencyKey) ??
          this.findByCanonical(i.canonicalJobId);
        if (!re) throw err;
        return { record: re, created: false };
      }
      const row = this.db
        .prepare<[string], AttemptRow>(
          "SELECT * FROM application_attempts WHERE id = ?",
        )
        .get(id)!;
      return { record: this.materialize(row, i.package)!, created: true };
    });
    return txn(input);
  }

  /** Update an existing row's state + auxiliary fields. */
  update(
    id: string,
    patch: {
      status?: JobApplicationStatus;
      packageState?: ApplicationPackageState;
      approvalId?: string | null;
      failureReason?: string | null;
      needsUserReviewReason?: string | null;
      preparedAuditId?: string | null;
      lastTransitionAuditId?: string | null;
      progressSteps?: ApplicationProgressStep[];
      validation?: ApplicationValidationResult | null;
      completed?: boolean;
    },
  ): void {
    const now = new Date().toISOString();
    const sets: string[] = [];
    const args: (string | number | null)[] = [];

    if (patch.status !== undefined) {
      sets.push("state = ?");
      args.push(patch.status);
    }
    if (patch.packageState !== undefined) {
      sets.push("package_state = ?");
      args.push(patch.packageState);
    }
    if (patch.approvalId !== undefined) {
      sets.push("approval_id = ?");
      args.push(patch.approvalId);
    }
    if (patch.failureReason !== undefined) {
      sets.push("failure_reason = ?");
      args.push(patch.failureReason);
    }
    if (patch.needsUserReviewReason !== undefined) {
      sets.push("needs_user_review_reason = ?");
      args.push(patch.needsUserReviewReason);
    }
    if (patch.preparedAuditId !== undefined) {
      sets.push("prepared_audit_id = ?");
      args.push(patch.preparedAuditId);
    }
    if (patch.lastTransitionAuditId !== undefined) {
      sets.push("last_transition_audit_id = ?");
      args.push(patch.lastTransitionAuditId);
    }
    if (patch.progressSteps !== undefined) {
      sets.push("progress_steps_json = ?");
      args.push(JSON.stringify(patch.progressSteps));
    }
    if (patch.validation !== undefined) {
      sets.push("validation_json = ?");
      args.push(
        patch.validation === null ? null : JSON.stringify(patch.validation),
      );
    }
    sets.push("updated_at = ?");
    args.push(now);
    if (patch.completed) {
      sets.push("completed_at = ?");
      args.push(now);
    }
    args.push(id);
    this.db
      .prepare(`UPDATE application_attempts SET ${sets.join(", ")} WHERE id = ?`)
      .run(...args);
  }

  /** Read a single record + materialize the embedded canonical job. */
  get(id: string): ApplicationRecord | null {
    const row = this.db
      .prepare<[string], AttemptRow>(
        "SELECT * FROM application_attempts WHERE id = ?",
      )
      .get(id);
    if (!row) return null;
    return this.materialize(row);
  }

  /** Read every record, most recent first. */
  listAll(): ApplicationRecord[] {
    const rows = this.db
      .prepare<[], AttemptRow>(
        "SELECT * FROM application_attempts ORDER BY created_at DESC",
      )
      .all();
    return rows
      .map((r) => this.materialize(r))
      .filter((r): r is ApplicationRecord => r !== null);
  }

  /**
   * Canonical-job ids that should NOT appear on the available list.
   *
   * The "live" predicate — which attempt states block re-surfacing —
   * is policy, not persistence; the canonical list lives in
   * `NON_BLOCKING_ATTEMPT_STATES` (see `_constants.ts`). The SQL
   * stays here because the read is over `application_attempts`, but
   * the state algebra is imported so adding / removing a blocking
   * state is a one-line change in `_constants.ts`.
   */
  liveCanonicalJobIds(): Set<string> {
    const rows = this.db
      .prepare<[], { canonical_job_id: string; state: string }>(
        "SELECT canonical_job_id, state FROM application_attempts",
      )
      .all();
    const set = new Set<string>();
    for (const r of rows) {
      if (NON_BLOCKING_ATTEMPT_STATES.has(r.state)) continue;
      set.add(r.canonical_job_id);
    }
    return set;
  }

  /**
   * Successful applications since `since`, returned as raw `(company)`
   * rows. The caller is responsible for normalizing the company field
   * and rolling up counts — that's policy
   * (`MAX_AVAILABLE_JOBS_PER_COMPANY`, `RECENT_APPLICATION_*`) and
   * lives in `JobsService`, not the repo.
   */
  recentAppliedCompanyRows(since: Date): Array<{ company: string }> {
    return this.db
      .prepare<[string], { company: string }>(
        `SELECT c.company AS company
           FROM application_attempts AS a
          JOIN canonical_jobs AS c ON c.id = a.canonical_job_id
          WHERE a.state = 'applied'
            AND COALESCE(a.completed_at, a.updated_at, a.created_at) >= ?`,
      )
      .all(since.toISOString());
  }

  findByCanonical(canonicalJobId: string): ApplicationRecord | null {
    const row = this.db
      .prepare<[string], AttemptRow>(
        `SELECT * FROM application_attempts WHERE canonical_job_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(canonicalJobId);
    return row ? this.materialize(row) : null;
  }

  findByIdempotencyKey(key: string): ApplicationRecord | null {
    if (!key) return null;
    const row = this.db
      .prepare<[string], AttemptRow>(
        "SELECT * FROM application_attempts WHERE idempotency_key = ?",
      )
      .get(key);
    return row ? this.materialize(row) : null;
  }

  // ---- internals ------------------------------------------------------

  private materialize(
    row: AttemptRow,
    seedPackage?: ApplicationPackage,
  ): ApplicationRecord | null {
    const canonical = this.canonical.read(row.canonical_job_id);
    if (!canonical) return null;
    const pkg: ApplicationPackage =
      seedPackage ?? this.reconstructPackage(row, canonical);
    const progressSteps = parseProgressSteps(row.progress_steps_json);
    const validation = parseValidation(row.validation_json);
    return {
      id: row.id,
      canonicalJobId: row.canonical_job_id,
      canonicalJob: canonical,
      status: row.state as JobApplicationStatus,
      statusReason:
        row.failure_reason ?? row.needs_user_review_reason ?? null,
      package: pkg,
      approvalId: row.approval_id,
      idempotencyKey: row.idempotency_key ?? row.id,
      progressSteps,
      validation,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
    };
  }

  private reconstructPackage(
    row: AttemptRow,
    canonical: CanonicalJob,
  ): ApplicationPackage {
    const inputs = JSON.parse(row.inputs_json) as ApplicationPackage["inputs"];
    const providerPreview = JSON.parse(
      row.provider_preview_json,
    ) as ApplicationPackage["providerPreview"];
    const jobSnapshot = JSON.parse(
      row.job_snapshot_json,
    ) as ApplicationPackage["jobSnapshot"];
    const provider = row.source_provider as ApplicationPackage["provider"];
    return {
      id: row.id,
      jobId: inputs.jobId,
      provider,
      jobSnapshot,
      state:
        (row.package_state as ApplicationPackageState | null) ??
        "prepared",
      preparedAt: row.created_at,
      updatedAt: row.updated_at,
      approvalId: row.approval_id,
      preparedAuditId: row.prepared_audit_id ?? "",
      lastTransitionAuditId:
        row.last_transition_audit_id ?? row.prepared_audit_id ?? "",
      dummyMode: true,
      inputs,
      providerPreview,
    } satisfies ApplicationPackage & { jobSnapshot: typeof jobSnapshot };
  }
}

function parseProgressSteps(raw: string | null): ApplicationProgressStep[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s): s is ApplicationProgressStep =>
        s !== null &&
        typeof s === "object" &&
        typeof (s as { stage?: unknown }).stage === "string" &&
        typeof (s as { label?: unknown }).label === "string" &&
        typeof (s as { status?: unknown }).status === "string" &&
        typeof (s as { at?: unknown }).at === "string",
    );
  } catch {
    return [];
  }
}

function parseValidation(
  raw: string | null,
): ApplicationValidationResult | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      typeof (parsed as { outcome?: unknown }).outcome === "string" &&
      typeof (parsed as { reason?: unknown }).reason === "string" &&
      typeof (parsed as { at?: unknown }).at === "string" &&
      Array.isArray((parsed as { channelsChecked?: unknown }).channelsChecked)
    ) {
      return parsed as ApplicationValidationResult;
    }
    return null;
  } catch {
    return null;
  }
}
