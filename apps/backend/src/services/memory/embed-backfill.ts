import type { MemoryEmbedBackfillResponse } from "@labz/contracts";

import type { AuditLog } from "../audit.js";
import { assertMemoryAllow } from "./_logger.js";
import type { MemoryStoreService } from "./store.js";
import type { MemoryTask, MemoryTaskOutcome } from "./_task.js";
import { auditAction } from "../permissions.js";

/**
 * Embedding backfill (ADR-0023).
 *
 * One-shot pass that ensures every `memory_records` row has an
 * up-to-date embedding under the currently configured model. Used
 * after an initial enable, an embedding-model change, or whenever
 * the operator wants to reset the corpus.
 *
 * Hard rules:
 *   - Bounded per call: max 200 records per request (configurable).
 *   - Never throws on individual record failures; each is audit-
 *     logged inside `MemoryStoreService.ensureEmbedding`.
 *   - Returns counts only — never the vectors or source content.
 */

const ACTOR = "backend.services.memory.embed-backfill";

export class EmbeddingBackfillService {
  constructor(
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
  ) {}

  async run(limit = 200): Promise<MemoryEmbedBackfillResponse> {
    this.allow("labz.memory.embed.backfill");
    const cfg = this.store.embeddingConfig();
    if (!cfg.enabled) {
      return {
        embedded: 0,
        skipped: 0,
        errors: 0,
        total: 0,
        model: cfg.model,
        dim: cfg.dim,
        generatedAt: new Date().toISOString(),
      };
    }
    const ids = this.store.listIdsMissingEmbedding(cfg.model, limit);
    let embedded = 0;
    let errors = 0;
    for (const id of ids) {
      try {
        const ok = await this.store.ensureEmbedding(id);
        if (ok) embedded++;
        else errors++;
      } catch {
        errors++;
      }
    }
    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "labz.memory.embed.backfill",
      target: "memory:embed-backfill",
      outcome: "success",
      detail: {
        op: "backfill",
        total: ids.length,
        embedded,
        errors,
        model: cfg.model,
        dim: cfg.dim,
      },
    });
    return {
      embedded,
      skipped: ids.length - embedded - errors,
      errors,
      total: ids.length,
      model: cfg.model,
      dim: cfg.dim,
      generatedAt: new Date().toISOString(),
    };
  }

  private allow(actionClass: string): void {
    assertMemoryAllow(actionClass, "embed-backfill");
  }
}

/**
 * `MemoryTask` adapter (ADR-0035). Wraps `EmbeddingBackfillService.run()`
 * in the uniform scheduler contract. Local-only — reads/writes SQLite;
 * the embedding HTTP call goes through the already-authorised
 * `OpenAiEmbeddingProvider` (ADR-0023), which is the same path the
 * operator-triggered route uses. Bounded per pass.
 */
export function embedBackfillMemoryTask(
  service: EmbeddingBackfillService,
  options: { limit?: number } = {},
): MemoryTask {
  const limit = options.limit ?? 200;
  return {
    name: "embed-backfill",
    intervalEnvKey: "LABZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES",
    async run(): Promise<MemoryTaskOutcome> {
      const out = await service.run(limit);
      return {
        embedded: out.embedded,
        skipped: out.skipped,
        errors: out.errors,
        total: out.total,
        model: out.model,
        dim: out.dim,
      };
    },
  };
}
