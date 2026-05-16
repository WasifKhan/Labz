import type { MemoryEmbedBackfillResponse } from "@waz/contracts";

import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";

import type { MemoryStoreService } from "./store.js";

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
    this.allow("waz.memory.embed.backfill");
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
    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.memory.embed.backfill",
      riskClass: "low",
      reversibility: "reversible",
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
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`embed-backfill action no longer authorized: ${actionClass}`);
    }
  }
}
