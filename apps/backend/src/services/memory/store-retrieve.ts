import type { MemoryRecord, MemoryRecordKind } from "@labz/contracts";

import {
  ACTOR,
  type EmbeddingRow,
  type MemoryRow,
  type StoreContext,
  VALID_KINDS,
  auditAction,
  clampInt,
  cosine,
  escapeRegExp,
  toRecord,
} from "./_store-deps.js";

/**
 * Memory-record retrieval (ADR-0021 + ADR-0023 semantic blend).
 * Extracted from `store.ts` per the locked decomposition plan.
 *
 * The audit row at the end of `retrieveInternal` is the system-of-
 * record for ADR-0023 "semantic retrieval used?" telemetry; its
 * outcome / detail keys are preserved byte-for-byte.
 */

export interface MemoryRetrievalQuery {
  keywords?: string[];
  kinds?: MemoryRecordKind[];
  limit?: number;
  /** When true, also pull the freshest N records regardless of keyword match. */
  includeRecent?: boolean;
  /**
   * Raw query text (ADR-0023). When provided AND embeddings are
   * enabled AND the embedder is configured, the store embeds the
   * query and blends a cosine-similarity term into the rank score.
   * Falls back to lexical scoring on any failure path.
   */
  queryText?: string;
}

/**
 * Retrieve memory records relevant to a query. Best-effort: case-
 * insensitive substring match on `content` and `key`, ranked by
 * salience + recency. Records with `includeRecent` also surface
 * the freshest N regardless of keyword hits — so a brand-new
 * "remember this" note shows up on the very next turn.
 */
export function retrieve(ctx: StoreContext, query: MemoryRetrievalQuery): MemoryRecord[] {
  return retrieveInternal(ctx, query, null);
}

/**
 * Async variant that pulls in semantic similarity (ADR-0023). The
 * chat service calls this; legacy callers and tests keep using
 * `retrieve()` and get the lexical-only path.
 */
export async function retrieveWithSemantics(
  ctx: StoreContext,
  query: MemoryRetrievalQuery,
): Promise<MemoryRecord[]> {
  let queryVector: number[] | null = null;
  if (
    ctx.embeddingCfg.enabled &&
    ctx.embedder?.isConfigured() &&
    typeof query.queryText === "string" &&
    query.queryText.trim().length > 0
  ) {
    try {
      const { vectors, dim } = await ctx.embedder.embed({
        texts: [query.queryText.slice(0, 2_000)],
        model: ctx.embeddingCfg.model,
        timeoutMs: ctx.embeddingCfg.timeoutMs,
      });
      const v = vectors[0];
      if (v && v.length > 0 && (!ctx.embeddingCfg.dim || dim === ctx.embeddingCfg.dim)) {
        queryVector = v;
      }
    } catch {
      queryVector = null;
    }
  }
  return retrieveInternal(ctx, query, queryVector);
}

export function retrieveInternal(
  ctx: StoreContext,
  query: MemoryRetrievalQuery,
  queryVector: number[] | null,
): MemoryRecord[] {
  ctx.allow("labz.memory.read");
  const limit = clampInt(query.limit ?? 12, 1, 64);
  const keywords = (query.keywords ?? [])
    .map((k) => (typeof k === "string" ? k.trim().toLowerCase() : ""))
    .filter((k) => k.length >= 2)
    .slice(0, 12);
  const kinds = (query.kinds ?? []).filter((k) => VALID_KINDS.has(k));

  let rows = ctx.db
    .prepare<[], MemoryRow>(
      "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
        "FROM memory_records WHERE (expires_at IS NULL OR expires_at > datetime('now'))",
    )
    .all();
  if (kinds.length > 0) {
    const kindSet = new Set(kinds);
    rows = rows.filter((r) => kindSet.has(r.kind as MemoryRecordKind));
  }

  // Cosine-similarity lookup table for records whose embedding row
  // is present AND uses the configured model. Records without an
  // embedding contribute zero to the cosine term — they still
  // score on lexical + salience + recency.
  const cosineWeight = ctx.embeddingCfg.cosineWeight;
  const cosineByRecord = new Map<string, number>();
  if (queryVector && rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => "?").join(",");
    const embRows = ctx.db
      .prepare<unknown[], EmbeddingRow>(
        `SELECT record_id, model, dim, vector, created_at FROM memory_embeddings ` +
          `WHERE model = ? AND record_id IN (${placeholders})`,
      )
      .all(ctx.embeddingCfg.model, ...ids);
    for (const row of embRows) {
      try {
        const v = JSON.parse(row.vector) as number[];
        if (!Array.isArray(v) || v.length !== queryVector.length) continue;
        const cos = cosine(queryVector, v);
        if (Number.isFinite(cos)) cosineByRecord.set(row.record_id, cos);
      } catch {
        // Skip malformed rows.
      }
    }
  }

  // Score by keyword hits (weighted) + salience + recency + cosine.
  const now = Date.now();
  const ranked = rows.map((r) => {
    const haystack = `${r.content}\n${r.key ?? ""}\n${r.source_label ?? ""}`.toLowerCase();
    let hits = 0;
    for (const k of keywords) {
      const escaped = escapeRegExp(k);
      const exact = new RegExp(`(^|[^a-z0-9_])${escaped}([^a-z0-9_]|$)`, "i");
      if (exact.test(haystack)) {
        hits += k.length <= 3 ? 2 : 1;
      } else if (k.length >= 4 && haystack.includes(k)) {
        hits++;
      }
    }
    const days = Math.max(
      0,
      (now - new Date(r.updated_at).getTime()) / 86_400_000,
    );
    const recencyBoost = Math.max(0, 30 - Math.min(days, 60)); // 0..30
    const cos = cosineByRecord.get(r.id) ?? 0;
    const score =
      hits * 25 +
      (r.salience ?? 50) +
      recencyBoost +
      Math.max(0, cos) * cosineWeight;
    // A record qualifies as a "match" when either a lexical hit OR
    // a meaningful cosine similarity (>= 0.5) connects it to the
    // query.
    const matched = hits > 0 || cos >= 0.5;
    return { r, score, hits, cos, matched };
  });

  let selected = ranked
    .filter((x) => x.matched)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.r);

  if (query.includeRecent !== false) {
    const recent = ranked
      .filter((x) => !x.matched)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.r);
    // Top recent fills out the rest of the budget.
    for (const r of recent) {
      if (selected.length >= limit) break;
      if (!selected.find((s) => s.id === r.id)) selected.push(r);
    }
  }
  selected = selected.slice(0, limit);

  if (selected.length > 0) {
    const ids = selected.map((r) => r.id);
    const placeholders = ids.map(() => "?").join(",");
    const stampedAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE memory_records SET last_used_at = ? WHERE id IN (${placeholders})`,
      )
      .run(stampedAt, ...ids);
  }
  auditAction(ctx.audit, {
    actor: ACTOR,
    actionClass: "labz.memory.read",
    target: "memory:*",
    outcome: "success",
    detail: {
      op: "retrieve",
      keywordCount: keywords.length,
      kindCount: kinds.length,
      returned: selected.length,
      semanticUsed: queryVector !== null,
      semanticHits: ranked.filter((x) => x.cos >= 0.5).length,
    },
  });
  return selected.map(toRecord);
}
