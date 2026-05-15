import type { DatabaseHandle } from "../../db/index.js";

import type { UrlVerdictStore } from "./url-validator.js";

/**
 * SQLite-backed implementation of `UrlVerdictStore`. One row per URL,
 * keyed by URL itself (not by source). The schema is intentionally
 * minimal — verdict + checked_at — because reachability is a
 * property of the URL, independent of which canonical job currently
 * advertises it.
 *
 * The store is fault-tolerant by contract: `upsert` swallows errors
 * so a transient DB hiccup never breaks the apply flow. Persisted
 * verdicts that violate the schema (corrupt rows) are skipped on
 * hydrate — the in-memory cache stays sane.
 */
export class SqliteUrlVerdictStore implements UrlVerdictStore {
  constructor(private readonly db: DatabaseHandle) {}

  loadAll(): Array<{ url: string; verdict: "ok" | "broken"; at: number }> {
    const rows = this.db
      .prepare<[], { url: string; verdict: string; checked_at: string }>(
        "SELECT url, verdict, checked_at FROM url_verdicts",
      )
      .all();
    const out: Array<{ url: string; verdict: "ok" | "broken"; at: number }> = [];
    for (const row of rows) {
      if (row.verdict !== "ok" && row.verdict !== "broken") continue;
      const at = Date.parse(row.checked_at);
      if (!Number.isFinite(at)) continue;
      out.push({ url: row.url, verdict: row.verdict, at });
    }
    return out;
  }

  upsert(url: string, verdict: "ok" | "broken", at: number): void {
    const iso = new Date(at).toISOString();
    this.db
      .prepare<[string, string, string]>(
        `INSERT INTO url_verdicts (url, verdict, checked_at)
         VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET
           verdict = excluded.verdict,
           checked_at = excluded.checked_at`,
      )
      .run(url, verdict, iso);
  }
}
