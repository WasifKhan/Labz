import type { JobListing } from "@waz/contracts";

/**
 * Multi-board listing helper shared by every provider.
 *
 * Live mode can fan-out across several public boards per ATS (e.g.,
 * three Greenhouse boards for three companies in the AI ecosystem).
 * The provider supplies a per-slug fetch function; this helper:
 *
 *   1. Iterates every slug in parallel under the configured timeout.
 *   2. Stamps each listing's externalId with the originating slug
 *      (`<slug>::<id>`) when more than one slug is configured. The
 *      detail fetch later parses the prefix back out to know which
 *      board to query.
 *   3. Caps results at `limit`, splitting the budget evenly across
 *      slugs that returned non-zero rows (so a busy board cannot
 *      starve a smaller one entirely).
 */

export interface MultiBoardOutcome {
  /** Listings merged across slugs, ordered slug-by-slug. */
  listings: JobListing[];
  /** True iff at least one slug returned a non-zero live response. */
  anyLive: boolean;
  /** Free-form note for the audit log. Includes per-slug counts. */
  note: string;
}

export async function listAcrossBoards(
  slugs: string[],
  limit: number,
  fetchSlug: (slug: string) => Promise<JobListing[]>,
): Promise<MultiBoardOutcome> {
  const tasks = slugs.map(async (slug) => {
    try {
      const rows = await fetchSlug(slug);
      return { slug, rows, ok: true as const };
    } catch (err) {
      return {
        slug,
        rows: [] as JobListing[],
        ok: false as const,
        error: err instanceof Error ? err.name : "unknown",
      };
    }
  });
  const results = await Promise.all(tasks);
  const useMultiPrefix = slugs.length > 1;
  let anyLive = false;
  const merged: JobListing[] = [];
  for (const r of results) {
    if (r.ok && r.rows.length > 0) anyLive = true;
    const stamped = useMultiPrefix
      ? r.rows.map((row) => stampWithSlug(row, r.slug))
      : r.rows;
    merged.push(...stamped);
  }
  // Fair split: take roughly limit / numLivelyBoards from each non-empty
  // board, then top up if we still have headroom. Preserves variety.
  const groups = new Map<string, JobListing[]>();
  for (const r of results) groups.set(r.slug, []);
  for (const row of merged) {
    const slug = row.externalId.includes("::")
      ? row.externalId.split("::", 1)[0]!
      : slugs[0]!;
    const bucket = groups.get(slug);
    if (bucket) bucket.push(row);
  }
  const liveBuckets = [...groups.values()].filter((b) => b.length > 0);
  const perBoard = liveBuckets.length === 0
    ? limit
    : Math.max(1, Math.floor(limit / liveBuckets.length));
  const fair: JobListing[] = [];
  for (const b of liveBuckets) {
    fair.push(...b.slice(0, perBoard));
  }
  if (fair.length < limit) {
    for (const b of liveBuckets) {
      for (let i = perBoard; i < b.length && fair.length < limit; i += 1) {
        fair.push(b[i]!);
      }
    }
  }
  const note = results
    .map((r) => `${r.slug}: ${r.ok ? r.rows.length : `err(${r.error ?? "?"})`}`)
    .join(", ");
  return { listings: fair.slice(0, limit), anyLive, note };
}

/** Stamp the listing's externalId/id with the originating slug. */
function stampWithSlug(row: JobListing, slug: string): JobListing {
  if (row.externalId.includes("::")) return row;
  const stamped = `${slug}::${row.externalId}`;
  return {
    ...row,
    externalId: stamped,
    id: `${row.provider}:${stamped}`,
  };
}

/**
 * Parse a `<slug>::<id>` external id back into its parts. Returns
 * `slug = null` when the id was not multi-board-stamped.
 */
export function parseStampedExternalId(externalId: string): {
  slug: string | null;
  id: string;
} {
  const idx = externalId.indexOf("::");
  if (idx < 0) return { slug: null, id: externalId };
  return {
    slug: externalId.slice(0, idx),
    id: externalId.slice(idx + 2),
  };
}
