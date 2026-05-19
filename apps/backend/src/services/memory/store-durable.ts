import { randomUUID } from "node:crypto";

import type {
  MemoryRecord,
  MemoryRecordKind,
  MemoryRecordSource,
} from "@labz/contracts";

import {
  ACTOR,
  MAX_CONTENT_CHARS,
  MAX_KEY_CHARS,
  MAX_LABEL_CHARS,
  NotFoundError,
  type MemoryRow,
  type StoreContext,
  ValidationError,
  VALID_KINDS,
  VALID_SOURCES,
  auditAction,
  clampInt,
  toRecord,
} from "./_store-deps.js";

/**
 * Durable-record CRUD for the memory store (ADR-0021). Extracted
 * from `store.ts` per the locked decomposition plan. Audit / authorize
 * call sites preserved byte-for-byte in their pre-refactor positions.
 */

export interface MemoryUpsertInput {
  id?: string;
  kind: MemoryRecordKind;
  key?: string | null;
  content: string;
  source?: MemoryRecordSource;
  sourceMessageId?: string | null;
  sourceLabel?: string;
  salience?: number;
  expiresAt?: string | null;
}

export function upsert(ctx: StoreContext, input: MemoryUpsertInput): MemoryRecord {
  ctx.allow("labz.memory.write");
  const kind = validateKind(input.kind);
  const source = validateSource(input.source ?? "user");
  const content = validateContent(input.content);
  const key = validateKey(input.key);
  const sourceLabel = validateLabel(input.sourceLabel ?? "");
  const sourceMessageId = input.sourceMessageId?.trim() || null;
  const salience = clampInt(input.salience ?? 50, 0, 100);
  const expiresAt = input.expiresAt ?? null;
  const now = new Date().toISOString();

  // Dedupe by stable key when provided, else by exact (kind, content) tuple.
  let existing: MemoryRow | undefined;
  if (key) {
    existing = ctx.db
      .prepare<[string], MemoryRow>(
        "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
          "FROM memory_records WHERE key = ?",
      )
      .get(key);
  } else if (input.id) {
    existing = ctx.db
      .prepare<[string], MemoryRow>(
        "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
          "FROM memory_records WHERE id = ?",
      )
      .get(input.id);
  }

  const id = existing?.id ?? input.id ?? randomUUID();
  if (existing) {
    ctx.db
      .prepare<
        [
          string,
          string,
          string,
          string | null,
          string,
          number,
          string | null,
          string,
          string | null,
          string,
        ]
      >(
        "UPDATE memory_records SET kind = ?, content = ?, source = ?, source_message_id = ?, source_label = ?, salience = ?, expires_at = ?, updated_at = ?, key = COALESCE(?, key) WHERE id = ?",
      )
      .run(
        kind,
        content,
        source,
        sourceMessageId,
        sourceLabel,
        salience,
        expiresAt,
        now,
        key,
        id,
      );
  } else {
    ctx.db
      .prepare<
        [
          string,
          string,
          string | null,
          string,
          string,
          string | null,
          string,
          number,
          string | null,
          string,
          string,
        ]
      >(
        "INSERT INTO memory_records (id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        kind,
        key,
        content,
        source,
        sourceMessageId,
        sourceLabel,
        salience,
        expiresAt,
        now,
        now,
      );
  }
  const entry = auditAction(ctx.audit, {
    actor: ACTOR,
    actionClass: "labz.memory.write",
    target: `memory:${id}`,
    outcome: "success",
    detail: {
      op: existing ? "update" : "insert",
      kind,
      source,
      salience,
      contentChars: content.length,
      keyed: Boolean(key),
    },
  });
  // ADR-0023: fire-and-forget embedding refresh. Never block the
  // upsert response. Embedding failures are audit-logged inside
  // ensureEmbedding(). Tests that don't care about embedding can
  // disable the toggle in `embeddingConfig`.
  if (ctx.embeddingCfg.enabled && ctx.embedder?.isConfigured()) {
    void ctx.ensureEmbedding(id, content).catch(() => undefined);
  }
  return requireRecord(ctx, id, entry.id);
}

export function get(ctx: StoreContext, id: string): MemoryRecord | null {
  ctx.allow("labz.memory.read");
  const row = ctx.db
    .prepare<[string], MemoryRow>(
      "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
        "FROM memory_records WHERE id = ?",
    )
    .get(id);
  return row ? toRecord(row) : null;
}

export function list(ctx: StoreContext): MemoryRecord[] {
  ctx.allow("labz.memory.read");
  const rows = ctx.db
    .prepare<[], MemoryRow>(
      "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
        "FROM memory_records ORDER BY salience DESC, updated_at DESC",
    )
    .all();
  return rows.map(toRecord);
}

export function deleteRecord(
  ctx: StoreContext,
  id: string,
): { id: string; deleted: boolean; auditId: string } {
  ctx.allow("labz.memory.delete");
  const result = ctx.db.prepare<[string]>("DELETE FROM memory_records WHERE id = ?").run(id);
  const deleted = result.changes > 0;
  const entry = auditAction(ctx.audit, {
    actor: ACTOR,
    actionClass: "labz.memory.delete",
    target: `memory:${id}`,
    outcome: deleted ? "success" : "failure",
    detail: { op: "delete", deleted },
  });
  return { id, deleted, auditId: entry.id };
}

export function deleteKeyedRecordsByPrefixExcept(
  ctx: StoreContext,
  prefix: string,
  keepKeys: string[],
): number {
  ctx.allow("labz.memory.delete");
  const safePrefix = validateKey(prefix);
  if (!safePrefix) {
    throw new ValidationError("memory key prefix is required");
  }
  const keep = new Set(keepKeys.map((k) => validateKey(k)).filter(Boolean) as string[]);
  const rows = ctx.db
    .prepare<[number, string], { id: string; key: string }>(
      "SELECT id, key FROM memory_records WHERE key IS NOT NULL AND substr(key, 1, ?) = ?",
    )
    .all(safePrefix.length, safePrefix);
  const stale = rows.filter((r) => !keep.has(r.key));
  if (stale.length === 0) return 0;

  const remove = ctx.db.transaction((ids: string[]) => {
    const stmt = ctx.db.prepare<[string]>("DELETE FROM memory_records WHERE id = ?");
    for (const id of ids) stmt.run(id);
  });
  remove(stale.map((r) => r.id));
  auditAction(ctx.audit, {
    actor: ACTOR,
    actionClass: "labz.memory.delete",
    target: "memory:key-prefix",
    outcome: "success",
    detail: {
      op: "delete-key-prefix-stale",
      prefix,
      matched: rows.length,
      deleted: stale.length,
    },
  });
  return stale.length;
}

/** Convenience used by the route layer. */
export function requireRecord(
  ctx: StoreContext,
  id: string,
  auditIdForError?: string,
): MemoryRecord {
  const row = get(ctx, id);
  if (!row) {
    if (auditIdForError) {
      // The upsert path expects a record to exist after we just
      // wrote it. If it doesn't, something is very wrong.
      throw new Error(`Internal: memory record ${id} not found after upsert`);
    }
    throw new NotFoundError(`No memory record with id ${id}`);
  }
  return row;
}

export function validateKind(raw: MemoryRecordKind): MemoryRecordKind {
  if (!VALID_KINDS.has(raw)) {
    throw new ValidationError(`Unknown memory kind: ${String(raw)}`);
  }
  return raw;
}

export function validateSource(raw: MemoryRecordSource): MemoryRecordSource {
  if (!VALID_SOURCES.has(raw)) {
    throw new ValidationError(`Unknown memory source: ${String(raw)}`);
  }
  return raw;
}

export function validateContent(raw: string): string {
  if (typeof raw !== "string") {
    throw new ValidationError("memory content must be a string");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ValidationError("memory content must be non-empty");
  }
  if (trimmed.length > MAX_CONTENT_CHARS) {
    throw new ValidationError(`memory content exceeds ${MAX_CONTENT_CHARS} chars`);
  }
  return trimmed;
}

export function validateLabel(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length > MAX_LABEL_CHARS) {
    return trimmed.slice(0, MAX_LABEL_CHARS);
  }
  return trimmed;
}

export function validateKey(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  if (typeof raw !== "string") {
    throw new ValidationError("memory key must be a string or null");
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_KEY_CHARS) {
    throw new ValidationError(`memory key exceeds ${MAX_KEY_CHARS} chars`);
  }
  return trimmed;
}
