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
 *   - conversation_sessions, conversation_messages — persistent chat
 *     log; raw retention is one year (ADR-0021).
 *   - memory_records    — durable user-memory store (facts,
 *     preferences, corrections, recurring themes).
 *   - memory_sources    — per-source change-detection metadata (Drive
 *     truth/diary sync, widget snapshots, episodic rollups).
 *   - widget_snapshots  — last-known glanceable widget state, used
 *     by the startup-context bundle.
 */

export const SCHEMA_VERSION = 9;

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

-- Conversation sessions (ADR-0021). One row per chat session. A
-- session is bounded by a stable session_id that the frontend
-- generates (UUID stored in localStorage) so reloading the page
-- does not create a new session, but rotating localStorage does.
-- summary_json is a compact rolling summary maintained by the
-- conversation service (last N turns + LLM-generated digest).
CREATE TABLE IF NOT EXISTS conversation_sessions (
  id TEXT PRIMARY KEY,
  surface TEXT NOT NULL DEFAULT 'chat',
  started_at TEXT NOT NULL,
  last_message_at TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  summary_updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_conversation_sessions_recent
  ON conversation_sessions(last_message_at DESC);

-- Conversation messages (ADR-0021). Append-only. Retention is one
-- year, enforced by a periodic prune job (see ConversationService).
-- The role is "user" | "assistant" | "system" | "event"; event is
-- used to log meaningful widget actions (e.g. applied to job X).
CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  surface TEXT NOT NULL DEFAULT 'chat',
  importance INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT,
  extracted_memory_ids_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_session
  ON conversation_messages(session_id, created_at);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_recent
  ON conversation_messages(created_at DESC);

-- Durable user memory (ADR-0021). Stores stable facts, preferences,
-- corrections, ongoing-thread markers, and other long-lived
-- knowledge about Wasif. Distinct from user_preferences (which is
-- a flat key/value structured-preferences store under ADR-0015).
--
--   * kind — fact | preference | correction | instruction | theme
--            | project | relationship | note
--   * key  — optional canonical slug for dedupe (e.g. 'job.target.role').
--            NULL means free-form note.
--   * content — natural-language statement Waz can quote verbatim.
--   * source — 'user' | 'inferred' | 'system' | 'drive' | 'diary'.
--   * source_message_id — back-pointer into conversation_messages.id
--            when the record was extracted from chat. NULL when the
--            record came from a non-chat source (Drive sync, manual
--            seeding, etc.).
--   * source_label — short human-readable origin for the inspection
--            surface (e.g. 'chat session 2025-04-12', 'diary
--            2025-04-30.md').
--   * salience — 0..100. Higher = more important; survives
--            longer when retrieval has to truncate the candidate set.
--   * expires_at — optional ISO timestamp the record becomes stale.
CREATE TABLE IF NOT EXISTS memory_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  key TEXT,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  source_message_id TEXT,
  source_label TEXT NOT NULL DEFAULT '',
  salience INTEGER NOT NULL DEFAULT 50,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_memory_records_kind
  ON memory_records(kind);

CREATE INDEX IF NOT EXISTS idx_memory_records_key
  ON memory_records(key);

CREATE INDEX IF NOT EXISTS idx_memory_records_recent
  ON memory_records(updated_at DESC);

-- Source-specific memory + change detection (ADR-0021). One row
-- per externally-tracked artifact: a Drive file, a folder summary,
-- an episodic rollup. external_revision / external_modified_at
-- let us skip reprocessing when the upstream artifact hasn't
-- changed.
CREATE TABLE IF NOT EXISTS memory_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_revision TEXT,
  external_modified_at TEXT,
  label TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  byte_size INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT NOT NULL,
  error TEXT,
  UNIQUE(kind, external_id)
);

CREATE INDEX IF NOT EXISTS idx_memory_sources_kind
  ON memory_sources(kind);

-- Widget snapshots (ADR-0021). Compact key/value of the last
-- glanceable state per widget (jobs, banking, calendar, gmail
-- preview, etc.) so the startup-context bundle can quote 'last
-- time you applied to N jobs / had M unread emails' without
-- re-fetching every panel synchronously.
CREATE TABLE IF NOT EXISTS widget_snapshots (
  key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  captured_at TEXT NOT NULL
);

-- Semantic-retrieval embeddings (ADR-0023). One row per record
-- in memory_records. ON DELETE CASCADE keeps the embedding store
-- coherent on revocation. The vector is JSON-encoded float[]
-- because the foundation slice does not adopt sqlite-vec /
-- pgvector yet; brute-force cosine scan over a few-thousand-row
-- corpus is < 5 ms on local SQLite.
--
--   * model — embedding model id (e.g. text-embedding-3-small).
--             Mixed-model corpora are tolerated; the retrieval
--             path only compares vectors that share a model id.
--   * dim   — vector dimension; sanity-checked on insert.
CREATE TABLE IF NOT EXISTS memory_embeddings (
  record_id TEXT PRIMARY KEY REFERENCES memory_records(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_embeddings_model
  ON memory_embeddings(model);
`;
