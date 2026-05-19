import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import type { AuditEntry } from "@labz/contracts";

/**
 * Audit-log query / assertion helpers for tests.
 *
 * The backend exposes the in-memory audit ring buffer at
 * `GET /api/audit?limit=N`. Tests that assert on audit entries
 * re-implement the same read-the-list-and-filter helpers, so they
 * live here once.
 *
 * `readAudit()` returns the freshest 500 entries by default — the
 * default ring buffer in tests is 500-ish (callers can opt up to 1k
 * via the limit option).
 */

export interface ReadAuditOptions {
  /** Cap on entries returned (matches the API parameter). Default 500. */
  limit?: number;
}

export async function readAudit(
  app: FastifyInstance,
  options: ReadAuditOptions = {},
): Promise<AuditEntry[]> {
  const limit = options.limit ?? 500;
  const res = await app.inject({
    method: "GET",
    url: `/api/audit?limit=${limit}`,
  });
  assert.equal(res.statusCode, 200, `GET /api/audit returned ${res.statusCode}`);
  const body = res.json() as { entries: AuditEntry[] };
  return body.entries;
}

/**
 * Return the freshest audit entry matching the `actionClass` /
 * `outcome` filter, or `undefined` when none exists.
 */
export function findAudit(
  entries: AuditEntry[],
  match: { actionClass: string; outcome?: AuditEntry["outcome"] },
): AuditEntry | undefined {
  return entries.find(
    (e) =>
      e.actionClass === match.actionClass &&
      (match.outcome === undefined || e.outcome === match.outcome),
  );
}

/**
 * Assert that the audit list contains at least one entry matching the
 * given `actionClass` + optional `outcome`. Returns the matching entry
 * so the caller can drill into its `detail` payload.
 *
 * The helper throws a descriptive error if nothing matches, including
 * the list of `actionClass` values that DID appear — saves the time
 * spent staring at "expected truthy" assertion failures.
 */
export function assertAuditContains(
  entries: AuditEntry[],
  match: { actionClass: string; outcome?: AuditEntry["outcome"] },
): AuditEntry {
  const hit = findAudit(entries, match);
  if (!hit) {
    const seen = entries
      .map((e) => `${e.actionClass}:${e.outcome}`)
      .slice(0, 20)
      .join(", ");
    throw new Error(
      `audit log missing entry for ${JSON.stringify(match)}. ` +
        `Saw (up to 20): [${seen}]`,
    );
  }
  return hit;
}

/**
 * Assert that NO audit entry exists for the given `actionClass` /
 * optional `outcome` filter. Use for "this action MUST NOT have
 * fired" assertions (e.g., a kill-switch test).
 */
export function assertAuditNotContains(
  entries: AuditEntry[],
  match: { actionClass: string; outcome?: AuditEntry["outcome"] },
): void {
  const hit = findAudit(entries, match);
  if (hit) {
    throw new Error(
      `audit log unexpectedly contained entry for ${JSON.stringify(match)}: ` +
        `${JSON.stringify({
          id: hit.id,
          actor: hit.actor,
          target: hit.target,
        })}`,
    );
  }
}
