import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

import Database from "better-sqlite3";

import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.js";

export type DatabaseHandle = Database.Database;

/**
 * Open or create the Labz local database. Foundation slice durable
 * storage lives in `apps/backend/data/labz.sqlite`, mounted on the
 * `labz-backend-data` Docker volume so it survives container rebuilds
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
  upsertSchemaVersion(db);
  return db;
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
