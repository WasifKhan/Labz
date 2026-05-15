import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

import Database from "better-sqlite3";

import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.js";

export type DatabaseHandle = Database.Database;

/**
 * Open or create the Waz local database. Foundation slice durable
 * storage lives in `apps/backend/data/waz.sqlite`, mounted on the
 * `waz-backend-data` Docker volume so it survives container rebuilds
 * (matches the existing google-tokens.json pattern).
 *
 * Tests pass `path === ":memory:"` to get an isolated in-process DB.
 *
 * Schema is created idempotently on open; the migration story here is
 * intentionally minimal (one numbered schema_version row + CREATE IF
 * NOT EXISTS DDL). Migrating to Postgres later is a swap of the
 * driver + a re-issue of the same DDL.
 */
export function openDatabase(path: string): DatabaseHandle {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA_SQL);
  applyAdditiveMigrations(db);
  upsertSchemaVersion(db);
  return db;
}

/**
 * Additive-only column migrations for tables that pre-existed the
 * current SCHEMA_VERSION. SQLite supports `ALTER TABLE … ADD COLUMN`
 * but not `IF NOT EXISTS`, so each addition probes `PRAGMA table_info`
 * before issuing the DDL. Drops and renames stay out of scope here;
 * the migration story remains intentionally minimal per ADR-0002.
 */
function applyAdditiveMigrations(db: DatabaseHandle): void {
  ensureColumn(db, "application_attempts", "progress_steps_json", "TEXT");
  ensureColumn(db, "application_attempts", "validation_json", "TEXT");
}

function ensureColumn(
  db: DatabaseHandle,
  table: string,
  column: string,
  type: string,
): void {
  const rows = db
    .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
    .all();
  if (rows.some((r) => r.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

function upsertSchemaVersion(db: DatabaseHandle): void {
  const row = db
    .prepare<[string], { value: string }>(
      "SELECT value FROM kv_meta WHERE key = ?",
    )
    .get("schema_version");
  if (row && Number(row.value) === SCHEMA_VERSION) return;
  db.prepare<[string, string]>(
    "INSERT INTO kv_meta(key, value) VALUES(?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run("schema_version", String(SCHEMA_VERSION));
}
