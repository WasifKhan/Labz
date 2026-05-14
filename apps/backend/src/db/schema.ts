/**
 * SQLite schema for Waz local persistence.
 *
 * Hard rules:
 *   - DDL only. No personal-data seeding here.
 *   - All durable application state lives in these tables, with
 *     uniqueness constraints that make duplicate applications a
 *     write-time error, not a write-time race (root CLAUDE.md §10).
 *   - Schema migrates to Postgres later — keep types portable (TEXT,
 *     INTEGER, REAL). No SQLite-specific column types.
 *
 * Tables:
 *   - canonical_jobs    — one row per real-world posting (cross-board).
 *   - job_sources       — per-board sighting of a canonical job.
 *   - application_attempts — durable record of every apply click.
 *   - kv_meta           — small bag for schema_version etc.
 */

export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS kv_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per real-world job posting. The canonical hash collapses
-- cross-board duplicates: it is derived from a normalized
-- (company, title, location) tuple (see services/jobs/canonical.ts).
CREATE TABLE IF NOT EXISTS canonical_jobs (
  id TEXT PRIMARY KEY,
  canonical_hash TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT NOT NULL,
  remote INTEGER NOT NULL DEFAULT 0,
  team TEXT,
  employment_type TEXT,
  compensation TEXT,
  summary TEXT NOT NULL,
  primary_provider TEXT NOT NULL,
  primary_provider_job_id TEXT NOT NULL,
  primary_url TEXT NOT NULL,
  posted_at TEXT,
  discovered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canonical_jobs_updated
  ON canonical_jobs(updated_at DESC);

-- Per-provider sighting of a canonical job. A canonical job may have
-- 1..N sightings. UNIQUE(provider, external_id) so the same posting
-- on the same board never produces duplicate sightings.
CREATE TABLE IF NOT EXISTS job_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_job_id TEXT NOT NULL REFERENCES canonical_jobs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  url TEXT NOT NULL,
  fixture INTEGER NOT NULL DEFAULT 0,
  apply_url TEXT,
  raw_summary TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(provider, external_id)
);

CREATE INDEX IF NOT EXISTS idx_job_sources_canonical
  ON job_sources(canonical_job_id);

-- Durable application record. Idempotency:
--   * UNIQUE(canonical_job_id) lock on a single live attempt per
--     canonical job. The application service ALWAYS upserts via this
--     constraint; concurrent clicks resolve to one row (root CLAUDE.md
--     §5.4 + §10).
--   * idempotency_key is a per-request key the caller may pass to
--     deduplicate retries.
--
-- The state column is the cross-cutting UI status (see
-- packages/contracts JobApplicationStatus). The narrower
-- ApplicationPackageState remains in package_state for backward
-- compatibility with the existing approval/audit flow.
CREATE TABLE IF NOT EXISTS application_attempts (
  id TEXT PRIMARY KEY,
  canonical_job_id TEXT NOT NULL REFERENCES canonical_jobs(id) ON DELETE CASCADE,
  source_provider TEXT NOT NULL,
  source_external_id TEXT NOT NULL,
  source_job_id TEXT NOT NULL,
  state TEXT NOT NULL,
  package_state TEXT,
  approval_id TEXT,
  resume_ref_json TEXT,
  failure_reason TEXT,
  needs_user_review_reason TEXT,
  prepared_audit_id TEXT,
  last_transition_audit_id TEXT,
  idempotency_key TEXT,
  inputs_json TEXT NOT NULL,
  provider_preview_json TEXT NOT NULL,
  job_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(canonical_job_id),
  UNIQUE(idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_application_attempts_state
  ON application_attempts(state);
`;
