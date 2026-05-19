/**
 * SQLite schema for Labz local persistence.
 *
 * Hard rules:
 *   - DDL only. No personal-data seeding here.
 *   - Schema migrates to Postgres later — keep types portable (TEXT,
 *     INTEGER, REAL). No SQLite-specific column types.
 *
 * Tables:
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
-- year, enforced by a periodic prune task (see ConversationService).
-- The role is "user" | "assistant" | "system" | "event".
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
-- knowledge about Labeeb. Distinct from user_preferences (which is
-- a flat key/value structured-preferences store under ADR-0015).
--
--   * kind — fact | preference | correction | instruction | theme
--            | project | relationship | note
--   * key  — optional canonical slug for dedupe (e.g. 'voice.tone').
--            NULL means free-form note.
--   * content — natural-language statement Labz can quote verbatim.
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
-- glanceable state per widget (banking, calendar, gmail preview,
-- etc.) so the startup-context bundle can quote recent local
-- context without re-fetching every panel synchronously.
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
