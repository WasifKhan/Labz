import type {
  MemoryRecord,
  MemoryRecordSource,
  MemorySourceSummary,
} from "@labz/contracts";

import type { DatabaseHandle } from "../../db/index.js";
import type { AuditLog } from "../audit.js";
import type { EmbeddingProvider } from "../../providers/openai-embeddings.js";
import { assertMemoryAllow } from "./_logger.js";

import type { EmbeddingConfig, StoreContext } from "./_store-deps.js";
import {
  deleteKeyedRecordsByPrefixExcept,
  deleteRecord,
  get,
  list,
  requireRecord,
  upsert,
  type MemoryUpsertInput,
} from "./store-durable.js";
import {
  countRecordsBySource,
  getSource,
  listAllSources,
  listSourcesByKind,
  upsertSource,
  type UpsertMemorySourceInput,
} from "./store-sources.js";
import {
  embeddingConfig,
  ensureEmbedding,
  getEmbedding,
  listIdsMissingEmbedding,
} from "./store-embeddings.js";
import {
  retrieve,
  retrieveWithSemantics,
  type MemoryRetrievalQuery,
} from "./store-retrieve.js";

/**
 * Durable memory store (ADR-0021).
 *
 * Stores the long-lived facts, preferences, corrections, themes,
 * and ongoing projects Labz uses to behave like a continuing
 * relationship. Distinct from `user_preferences` (ADR-0015), which
 * is the flat structured key/value store for the small set of
 * reserved preference keys. Memory records are free-form and
 * source-attributed.
 *
 * Discipline:
 *   - Every read / write authorises through `permissions.ts` and
 *     emits a metadata-only audit entry.
 *   - Idempotency: a memory record may declare a stable `key`. Upserts
 *     against the same `key` collapse to a single row.
 *   - Retrieval is best-effort entity/keyword + recency + salience
 *     + optional semantic similarity. Short proper names matter:
 *     relationship and diary questions often hinge on two- or
 *     three-letter names that a generic keyword filter would drop.
 *   - Personal data is the reason this store exists. There is no
 *     UX privacy barrier between Labeeb and his own data (root
 *     CLAUDE.md §16); the audit log still tracks reads so an
 *     accidental over-retrieve can be debugged.
 *
 * Per the locked decomposition plan, the class is a shell — every
 * method delegates to a free function in one of
 * `store-durable.ts`, `store-sources.ts`, `store-embeddings.ts`,
 * or `store-retrieve.ts`. The `StoreContext` typed `this`-shape is
 * declared in `_store-deps.ts`.
 */

// Public type re-exports — external consumers continue to import from
// this path; the surface is identical.
export type { MemoryUpsertInput, MemoryRetrievalQuery, UpsertMemorySourceInput, EmbeddingConfig };

export class MemoryStoreService implements StoreContext {
  readonly embeddingCfg: EmbeddingConfig;
  readonly embedder: EmbeddingProvider | null;

  constructor(
    readonly db: DatabaseHandle,
    readonly audit: AuditLog,
    options: {
      embedder?: EmbeddingProvider | null;
      embeddingConfig?: EmbeddingConfig | null;
    } = {},
  ) {
    this.embedder = options.embedder ?? null;
    this.embeddingCfg = options.embeddingConfig ?? {
      enabled: false,
      model: "text-embedding-3-small",
      dim: 1536,
      batchSize: 16,
      timeoutMs: 15_000,
      cosineWeight: 50,
    };
  }

  // ---- Durable records ------------------------------------------------

  upsert(input: MemoryUpsertInput): MemoryRecord {
    return upsert(this, input);
  }

  get(id: string): MemoryRecord | null {
    return get(this, id);
  }

  list(): MemoryRecord[] {
    return list(this);
  }

  delete(id: string): { id: string; deleted: boolean; auditId: string } {
    return deleteRecord(this, id);
  }

  deleteKeyedRecordsByPrefixExcept(prefix: string, keepKeys: string[]): number {
    return deleteKeyedRecordsByPrefixExcept(this, prefix, keepKeys);
  }

  requireRecord(id: string, auditIdForError?: string): MemoryRecord {
    return requireRecord(this, id, auditIdForError);
  }

  // ---- Memory sources -------------------------------------------------

  upsertSource(input: UpsertMemorySourceInput): MemorySourceSummary {
    return upsertSource(this, input);
  }

  getSource(kind: string, externalId: string): MemorySourceSummary | null {
    return getSource(this, kind, externalId);
  }

  listSourcesByKind(kind: string): MemorySourceSummary[] {
    return listSourcesByKind(this, kind);
  }

  listAllSources(): MemorySourceSummary[] {
    return listAllSources(this);
  }

  countRecordsBySource(source: MemoryRecordSource): number {
    return countRecordsBySource(this, source);
  }

  // ---- Embeddings -----------------------------------------------------

  ensureEmbedding(recordId: string, contentOverride?: string): Promise<boolean> {
    return ensureEmbedding(this, recordId, contentOverride);
  }

  getEmbedding(recordId: string): { model: string; dim: number; vector: number[] } | null {
    return getEmbedding(this, recordId);
  }

  listIdsMissingEmbedding(model: string, limit?: number): string[] {
    return listIdsMissingEmbedding(this, model, limit);
  }

  embeddingConfig(): EmbeddingConfig {
    return embeddingConfig(this);
  }

  // ---- Retrieval ------------------------------------------------------

  retrieve(query: MemoryRetrievalQuery): MemoryRecord[] {
    return retrieve(this, query);
  }

  retrieveWithSemantics(query: MemoryRetrievalQuery): Promise<MemoryRecord[]> {
    return retrieveWithSemantics(this, query);
  }

  // ---- Internals ------------------------------------------------------

  allow(actionClass: string): void {
    assertMemoryAllow(actionClass, "memory");
  }
}
