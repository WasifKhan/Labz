import type {
  MemoryRecord,
  MemoryRecordKind,
  MemoryRecordSource,
  MemorySourceSummary,
} from "@labz/contracts";

import type { DatabaseHandle } from "../../db/index.js";
import { NotFoundError, ValidationError } from "../../errors.js";

import type { AuditLog } from "../audit.js";
import type { EmbeddingProvider } from "../../providers/openai-embeddings.js";
import { assertMemoryAllow } from "./_logger.js";
import { auditAction } from "../permissions.js";

/**
 * Module-private types + helpers shared by the four `store-*.ts`
 * submodules (durable / sources / embeddings / retrieve). Underscore-
 * prefixed: not imported from outside `services/memory/`.
 */

export const ACTOR = "backend.services.memory.store";
export const VALID_KINDS: ReadonlySet<MemoryRecordKind> = new Set([
  "fact",
  "preference",
  "correction",
  "instruction",
  "theme",
  "project",
  "relationship",
  "note",
]);
export const VALID_SOURCES: ReadonlySet<MemoryRecordSource> = new Set([
  "user",
  "inferred",
  "system",
  "drive",
  "diary",
  "gmail",
]);

export const MAX_CONTENT_CHARS = 4_000;
export const MAX_LABEL_CHARS = 240;
export const MAX_KEY_CHARS = 120;

export interface MemoryRow {
  id: string;
  kind: string;
  key: string | null;
  content: string;
  source: string;
  source_message_id: string | null;
  source_label: string;
  salience: number;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

export interface SourceRow {
  id: string;
  kind: string;
  external_id: string;
  external_revision: string | null;
  external_modified_at: string | null;
  label: string;
  summary: string;
  byte_size: number;
  processed_at: string;
  error: string | null;
}

export interface EmbeddingRow {
  record_id: string;
  model: string;
  dim: number;
  vector: string;
  created_at: string;
}

export interface EmbeddingConfig {
  enabled: boolean;
  model: string;
  dim: number;
  batchSize: number;
  timeoutMs: number;
  cosineWeight: number;
}

/**
 * Live state + dependencies the free-function bodies share with the
 * shell class. Methods on the shell class delegate by passing
 * `this` as a `StoreContext`.
 */
export interface StoreContext {
  readonly db: DatabaseHandle;
  readonly audit: AuditLog;
  readonly embedder: EmbeddingProvider | null;
  readonly embeddingCfg: EmbeddingConfig;
  allow(actionClass: string): void;
  ensureEmbedding(recordId: string, contentOverride?: string): Promise<boolean>;
  get(id: string): MemoryRecord | null;
  getSource(kind: string, externalId: string): MemorySourceSummary | null;
}

export function toRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    kind: row.kind as MemoryRecordKind,
    key: row.key,
    content: row.content,
    source: row.source as MemoryRecordSource,
    sourceMessageId: row.source_message_id,
    sourceLabel: row.source_label ?? "",
    salience: row.salience ?? 50,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
  };
}

export function toSourceSummary(row: SourceRow): MemorySourceSummary {
  return {
    id: row.id,
    kind: row.kind,
    externalId: row.external_id,
    externalRevision: row.external_revision,
    externalModifiedAt: row.external_modified_at,
    label: row.label ?? "",
    summary: row.summary ?? "",
    byteSize: row.byte_size ?? 0,
    processedAt: row.processed_at,
    error: row.error,
  };
}

/**
 * Cosine similarity between two equal-dimension vectors (ADR-0023).
 * Returns 0 when either vector is the zero vector or the dims
 * mismatch — callers should treat 0 as "no signal" and fall back
 * to the lexical score.
 */
export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function clampInt(value: number, min: number, max: number): number {
  const trunc = Math.trunc(value);
  if (!Number.isFinite(trunc)) return min;
  return Math.min(Math.max(trunc, min), max);
}

// Re-exports for the submodules so they avoid duplicate imports.
export { NotFoundError, ValidationError, assertMemoryAllow, auditAction };
