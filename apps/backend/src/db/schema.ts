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
 *   - dismissed_jobs    — durable "not interested" markers (ADR-0013).
 *   - dismiss_rules     — standing "block all from X" rules (ADR-0014).
 *   - url_verdicts      — cached HEAD-probe results per job-posting URL.
 *   - kv_meta           — small bag for schema_version etc.
 */

export const SCHEMA_VERSION = 7;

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
  progress_steps_json TEXT,
  validation_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(canonical_job_id),
  UNIQUE(idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_application_attempts_state
  ON application_attempts(state);

-- Durable "not interested" markers for canonical jobs (ADR-0013).
--   * UNIQUE(canonical_job_id) — at most one active dismissal per
--     canonical row. Restore deletes the row; re-dismiss re-inserts.
--   * canonical_hash mirrors canonical_jobs.canonical_hash so a
--     dismissal survives even if the original canonical row is
--     re-discovered under a different id (e.g. fixture rotation).
--   * snapshot_json is a minimal label snapshot (title + company +
--     location) the history view renders when the canonical row is
--     no longer present.
CREATE TABLE IF NOT EXISTS dismissed_jobs (
  id TEXT PRIMARY KEY,
  canonical_job_id TEXT NOT NULL REFERENCES canonical_jobs(id) ON DELETE CASCADE,
  canonical_hash TEXT NOT NULL,
  reason TEXT,
  snapshot_json TEXT NOT NULL,
  dismissed_at TEXT NOT NULL,
  UNIQUE(canonical_job_id)
);

CREATE INDEX IF NOT EXISTS idx_dismissed_jobs_hash
  ON dismissed_jobs(canonical_hash);

-- Standing dismiss rules (ADR-0014). Currently the only "kind" is
-- 'company', matched against the normalized canonical company string
-- (services/jobs/canonical.ts: normalizeCompany). Future kinds
-- (e.g. 'title_pattern', 'location') would expand the union; the
-- table shape can carry them without DDL change.
--
--   * UNIQUE(kind, match_value) — re-creating the same rule is a
--     no-op; the existing row is returned.
--   * match_value is the normalized form so "Acme, Inc." and "Acme"
--     collapse to the same rule. display_value preserves the original
--     casing for the history view.
CREATE TABLE IF NOT EXISTS dismiss_rules (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  match_value TEXT NOT NULL,
  display_value TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(kind, match_value)
);

CREATE INDEX IF NOT EXISTS idx_dismiss_rules_kind
  ON dismiss_rules(kind);

-- Durable user-preferences store (ADR-0015). The foundation slice of
-- the durable memory layer (docs/memory/memory-architecture.md). One
-- row per stable, dotted key. value_json carries the JSON-encoded
-- value -- free-form per key. source distinguishes user-issued
-- writes from inferred or system-seeded ones; note is a human-
-- readable label for the inspection surface. Last write wins.
CREATE TABLE IF NOT EXISTS user_preferences (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  source TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- Cached URL-reachability verdicts (validator.ts). One row per
-- distinct external posting URL. The validator hydrates this on
-- boot, persists on each probe, and re-probes when a row's age
-- exceeds its in-memory TTL. URLs are global keys — two different
-- canonical jobs that link to the same URL share a single row.
--
--   * verdict — "ok" | "broken" — matches the in-memory enum.
--   * checked_at — ISO timestamp the verdict was last refreshed.
CREATE TABLE IF NOT EXISTS url_verdicts (
  url TEXT PRIMARY KEY,
  verdict TEXT NOT NULL,
  checked_at TEXT NOT NULL
);
`;
