import { openDatabase, type DatabaseHandle } from "../../src/db/index.js";

/**
 * In-memory SQLite bootstrap for tests.
 *
 * `openDatabase(":memory:")` is the actual production code path that
 * tests use today — this helper just wraps it so callers don't have
 * to thread the `":memory:"` literal everywhere and so they get a
 * `close()` shorthand.
 *
 * Returns `{ db, close }`. Callers MUST `close()` in `after(...)` —
 * better-sqlite3 holds OS resources.
 */
export interface TestDatabase {
  db: DatabaseHandle;
  close: () => void;
}

export function openTestDatabase(): TestDatabase {
  const db = openDatabase(":memory:");
  return {
    db,
    close: () => {
      try {
        db.close();
      } catch {
        // already closed — ignore.
      }
    },
  };
}
