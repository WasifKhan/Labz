import type { MemoryRecordSource, MemorySourceSummary } from "@labz/contracts";

import {
  MAX_LABEL_CHARS,
  type SourceRow,
  type StoreContext,
  ValidationError,
  toSourceSummary,
} from "./_store-deps.js";

/**
 * Memory-source (ADR-0028 prioritized Drive index, Gmail sync) CRUD
 * extracted from `store.ts` per the locked decomposition plan.
 */

export interface UpsertMemorySourceInput {
  kind: string;
  externalId: string;
  externalRevision?: string | null;
  externalModifiedAt?: string | null;
  label: string;
  summary: string;
  byteSize?: number;
  error?: string | null;
}

export function upsertSource(
  ctx: StoreContext,
  input: UpsertMemorySourceInput,
): MemorySourceSummary {
  ctx.allow("labz.memory.write");
  const kind = (input.kind ?? "").trim();
  const externalId = (input.externalId ?? "").trim();
  if (!kind || !externalId) {
    throw new ValidationError("memory_source: kind and externalId are required");
  }
  const summary = (input.summary ?? "").slice(0, 8_000);
  const label = (input.label ?? "").slice(0, MAX_LABEL_CHARS);
  const byteSize = Math.max(0, Math.trunc(input.byteSize ?? 0));
  const processedAt = new Date().toISOString();
  const id = `${kind}:${externalId}`;
  ctx.db
    .prepare<
      [
        string,
        string,
        string,
        string | null,
        string | null,
        string,
        string,
        number,
        string,
        string | null,
      ]
    >(
      "INSERT INTO memory_sources (id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(kind, external_id) DO UPDATE SET " +
        "  external_revision = excluded.external_revision, " +
        "  external_modified_at = excluded.external_modified_at, " +
        "  label = excluded.label, " +
        "  summary = excluded.summary, " +
        "  byte_size = excluded.byte_size, " +
        "  processed_at = excluded.processed_at, " +
        "  error = excluded.error",
    )
    .run(
      id,
      kind,
      externalId,
      input.externalRevision ?? null,
      input.externalModifiedAt ?? null,
      label,
      summary,
      byteSize,
      processedAt,
      input.error ?? null,
    );
  return requireSource(ctx, kind, externalId);
}

export function getSource(
  ctx: StoreContext,
  kind: string,
  externalId: string,
): MemorySourceSummary | null {
  ctx.allow("labz.memory.read");
  const row = ctx.db
    .prepare<[string, string], SourceRow>(
      "SELECT id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error " +
        "FROM memory_sources WHERE kind = ? AND external_id = ?",
    )
    .get(kind, externalId);
  return row ? toSourceSummary(row) : null;
}

export function listSourcesByKind(
  ctx: StoreContext,
  kind: string,
): MemorySourceSummary[] {
  ctx.allow("labz.memory.read");
  const rows = ctx.db
    .prepare<[string], SourceRow>(
      "SELECT id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error " +
        "FROM memory_sources WHERE kind = ? ORDER BY processed_at DESC",
    )
    .all(kind);
  return rows.map(toSourceSummary);
}

export function listAllSources(ctx: StoreContext): MemorySourceSummary[] {
  ctx.allow("labz.memory.read");
  const rows = ctx.db
    .prepare<[], SourceRow>(
      "SELECT id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error " +
        "FROM memory_sources ORDER BY processed_at DESC",
    )
    .all();
  return rows.map(toSourceSummary);
}

export function countRecordsBySource(
  ctx: StoreContext,
  source: MemoryRecordSource,
): number {
  ctx.allow("labz.memory.read");
  const row = ctx.db
    .prepare<[string], { count: number }>(
      "SELECT COUNT(*) AS count FROM memory_records WHERE source = ?",
    )
    .get(source);
  return Number(row?.count ?? 0);
}

export function requireSource(
  ctx: StoreContext,
  kind: string,
  externalId: string,
): MemorySourceSummary {
  const s = getSource(ctx, kind, externalId);
  if (!s) {
    throw new Error(`Internal: memory source ${kind}:${externalId} not found after upsert`);
  }
  return s;
}
