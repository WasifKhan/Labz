import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { openTestDatabase } from "./db.js";

/**
 * Smoke tests for `openTestDatabase`.
 *
 * Confirms the in-memory SQLite handle exposes the application
 * schema (a few canonical tables) and that `close()` is idempotent.
 */
describe("_helpers/db openTestDatabase", () => {
  it("opens an in-memory DB with the application schema applied", () => {
    const { db, close } = openTestDatabase();
    try {
      const tables = db
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type='table'",
        )
        .all()
        .map((r) => r.name);
      // Spot-check tables that have been in the schema since the
      // foundation slice — if these disappear the helper is the
      // least of our problems.
      assert.ok(tables.includes("kv_meta"), `kv_meta missing; saw ${tables.join(",")}`);
      assert.ok(
        tables.includes("application_attempts"),
        `application_attempts missing; saw ${tables.join(",")}`,
      );
    } finally {
      close();
    }
  });

  it("close() is idempotent", () => {
    const { close } = openTestDatabase();
    close();
    // Second call should swallow the error from better-sqlite3.
    close();
  });

  it("two opens produce isolated DBs", () => {
    const a = openTestDatabase();
    const b = openTestDatabase();
    try {
      a.db.exec(
        "CREATE TABLE IF NOT EXISTS _smoke (id INTEGER PRIMARY KEY)",
      );
      a.db.prepare("INSERT INTO _smoke (id) VALUES (1)").run();
      // `b` does NOT have the _smoke table because it's a separate
      // in-memory handle.
      const rows = b.db
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='_smoke'",
        )
        .all();
      assert.equal(rows.length, 0);
    } finally {
      a.close();
      b.close();
    }
  });
});
