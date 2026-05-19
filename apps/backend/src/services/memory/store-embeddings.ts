import {
  ACTOR,
  type EmbeddingConfig,
  type EmbeddingRow,
  type StoreContext,
  auditAction,
  clampInt,
} from "./_store-deps.js";

/**
 * Memory-record embedding accessors (ADR-0023). Extracted from
 * `store.ts` per the locked decomposition plan. The audit-row
 * shape and ordering inside `ensureEmbedding` are preserved
 * verbatim — the embedding feedback loop hinges on those
 * outcome / detail keys.
 */

/**
 * Best-effort embed-and-store for one record (ADR-0023). Never
 * throws; failures are audit-logged with metadata only. The
 * record content is the only payload — the audit detail records
 * model + dim + byte count, never the vector or the source text.
 */
export async function ensureEmbedding(
  ctx: StoreContext,
  recordId: string,
  contentOverride?: string,
): Promise<boolean> {
  if (!ctx.embeddingCfg.enabled) return false;
  if (!ctx.embedder?.isConfigured()) return false;
  ctx.allow("labz.memory.embed.write");
  let content = contentOverride;
  if (!content) {
    const row = ctx.db
      .prepare<[string], { content: string }>(
        "SELECT content FROM memory_records WHERE id = ?",
      )
      .get(recordId);
    if (!row) return false;
    content = row.content;
  }
  try {
    const { vectors, model, dim } = await ctx.embedder.embed({
      texts: [content],
      model: ctx.embeddingCfg.model,
      timeoutMs: ctx.embeddingCfg.timeoutMs,
    });
    const vec = vectors[0];
    if (!vec || vec.length === 0) return false;
    if (ctx.embeddingCfg.dim > 0 && dim !== ctx.embeddingCfg.dim) {
      // Configured dim mismatch — reject to keep similarity math
      // honest. Audit-logged so the operator can surface a misconfig.
      auditAction(ctx.audit, {
        actor: ACTOR,
        actionClass: "labz.memory.embed.write",
        target: `memory:${recordId}`,
        outcome: "failure",
        detail: {
          op: "embed",
          reason: "dim-mismatch",
          expectedDim: ctx.embeddingCfg.dim,
          actualDim: dim,
          model,
        },
      });
      return false;
    }
    const now = new Date().toISOString();
    ctx.db
      .prepare<[string, string, number, string, string]>(
        "INSERT INTO memory_embeddings (record_id, model, dim, vector, created_at) " +
          "VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(record_id) DO UPDATE SET " +
          "  model = excluded.model, " +
          "  dim = excluded.dim, " +
          "  vector = excluded.vector, " +
          "  created_at = excluded.created_at",
      )
      .run(recordId, model, dim, JSON.stringify(vec), now);
    auditAction(ctx.audit, {
      actor: ACTOR,
      actionClass: "labz.memory.embed.write",
      target: `memory:${recordId}`,
      outcome: "success",
      detail: {
        op: "embed",
        model,
        dim,
        contentChars: content.length,
      },
    });
    return true;
  } catch (err) {
    auditAction(ctx.audit, {
      actor: ACTOR,
      actionClass: "labz.memory.embed.write",
      target: `memory:${recordId}`,
      outcome: "failure",
      detail: {
        op: "embed",
        reason: err instanceof Error ? err.message.slice(0, 200) : "unknown",
      },
    });
    return false;
  }
}

/** Read the stored embedding for a record id; null if absent. */
export function getEmbedding(
  ctx: StoreContext,
  recordId: string,
): { model: string; dim: number; vector: number[] } | null {
  ctx.allow("labz.memory.embed.read");
  const row = ctx.db
    .prepare<[string], EmbeddingRow>(
      "SELECT record_id, model, dim, vector, created_at FROM memory_embeddings WHERE record_id = ?",
    )
    .get(recordId);
  if (!row) return null;
  try {
    const vector = JSON.parse(row.vector) as number[];
    if (!Array.isArray(vector)) return null;
    return { model: row.model, dim: row.dim, vector };
  } catch {
    return null;
  }
}

/** Ids of records that lack an embedding row for the current model. */
export function listIdsMissingEmbedding(
  ctx: StoreContext,
  model: string,
  limit = 1_000,
): string[] {
  ctx.allow("labz.memory.embed.read");
  const n = clampInt(limit, 1, 10_000);
  const rows = ctx.db
    .prepare<[string, number], { id: string }>(
      "SELECT r.id FROM memory_records r " +
        "LEFT JOIN memory_embeddings e ON e.record_id = r.id " +
        "WHERE e.record_id IS NULL OR e.model != ? " +
        "ORDER BY r.updated_at DESC LIMIT ?",
    )
    .all(model, n);
  return rows.map((r) => r.id);
}

/** Snapshot of the embedding configuration this store is using. */
export function embeddingConfig(ctx: StoreContext): EmbeddingConfig {
  return { ...ctx.embeddingCfg };
}
