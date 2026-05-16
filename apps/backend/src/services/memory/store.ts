import { randomUUID } from "node:crypto";

import type {
  MemoryRecord,
  MemoryRecordKind,
  MemoryRecordSource,
  MemorySourceSummary,
} from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";
import { NotFoundError, ValidationError } from "../../errors.js";

import type { AuditLog } from "../audit.js";
import type {
  EmbeddingProvider,
} from "../../providers/openai-embeddings.js";
import { assertMemoryAllow } from "./_logger.js";
import { auditAction } from "../permissions.js";

/**
 * Durable memory store (ADR-0021).
 *
 * Stores the long-lived facts, preferences, corrections, themes,
 * and ongoing projects Waz uses to behave like a continuing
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
 *     UX privacy barrier between Wasif and his own data (root
 *     CLAUDE.md §16); the audit log still tracks reads so an
 *     accidental over-retrieve can be debugged.
 */

const ACTOR = "backend.services.memory.store";
const VALID_KINDS: ReadonlySet<MemoryRecordKind> = new Set([
  "fact",
  "preference",
  "correction",
  "instruction",
  "theme",
  "project",
  "relationship",
  "note",
]);
const VALID_SOURCES: ReadonlySet<MemoryRecordSource> = new Set([
  "user",
  "inferred",
  "system",
  "drive",
  "diary",
  "gmail",
]);

const MAX_CONTENT_CHARS = 4_000;
const MAX_LABEL_CHARS = 240;
const MAX_KEY_CHARS = 120;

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

interface MemoryRow {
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

interface SourceRow {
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

export interface EmbeddingConfig {
  enabled: boolean;
  model: string;
  dim: number;
  batchSize: number;
  timeoutMs: number;
  cosineWeight: number;
}

interface EmbeddingRow {
  record_id: string;
  model: string;
  dim: number;
  vector: string;
  created_at: string;
}

export class MemoryStoreService {
  private readonly embeddingCfg: EmbeddingConfig;
  private readonly embedder: EmbeddingProvider | null;

  constructor(
    private readonly db: DatabaseHandle,
    private readonly audit: AuditLog,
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

  /** Snapshot of the embedding configuration this store is using. */
  embeddingConfig(): EmbeddingConfig {
    return { ...this.embeddingCfg };
  }

  upsert(input: MemoryUpsertInput): MemoryRecord {
    this.allow("waz.memory.write");
    const kind = this.validateKind(input.kind);
    const source = this.validateSource(input.source ?? "user");
    const content = this.validateContent(input.content);
    const key = this.validateKey(input.key);
    const sourceLabel = this.validateLabel(input.sourceLabel ?? "");
    const sourceMessageId = input.sourceMessageId?.trim() || null;
    const salience = clampInt(input.salience ?? 50, 0, 100);
    const expiresAt = input.expiresAt ?? null;
    const now = new Date().toISOString();

    // Dedupe by stable key when provided, else by exact (kind, content) tuple.
    let existing: MemoryRow | undefined;
    if (key) {
      existing = this.db
        .prepare<[string], MemoryRow>(
          "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
            "FROM memory_records WHERE key = ?",
        )
        .get(key);
    } else if (input.id) {
      existing = this.db
        .prepare<[string], MemoryRow>(
          "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
            "FROM memory_records WHERE id = ?",
        )
        .get(input.id);
    }

    const id = existing?.id ?? input.id ?? randomUUID();
    if (existing) {
      this.db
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
      this.db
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
    const entry = auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "waz.memory.write",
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
    if (this.embeddingCfg.enabled && this.embedder?.isConfigured()) {
      void this.ensureEmbedding(id, content).catch(() => undefined);
    }
    return this.requireRecord(id, entry.id);
  }

  get(id: string): MemoryRecord | null {
    this.allow("waz.memory.read");
    const row = this.db
      .prepare<[string], MemoryRow>(
        "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
          "FROM memory_records WHERE id = ?",
      )
      .get(id);
    return row ? toRecord(row) : null;
  }

  list(): MemoryRecord[] {
    this.allow("waz.memory.read");
    const rows = this.db
      .prepare<[], MemoryRow>(
        "SELECT id, kind, key, content, source, source_message_id, source_label, salience, expires_at, created_at, updated_at, last_used_at " +
          "FROM memory_records ORDER BY salience DESC, updated_at DESC",
      )
      .all();
    return rows.map(toRecord);
  }

  delete(id: string): { id: string; deleted: boolean; auditId: string } {
    this.allow("waz.memory.delete");
    const result = this.db.prepare<[string]>("DELETE FROM memory_records WHERE id = ?").run(id);
    const deleted = result.changes > 0;
    const entry = auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "waz.memory.delete",
      target: `memory:${id}`,
      outcome: deleted ? "success" : "failure",
      detail: { op: "delete", deleted },
    });
    return { id, deleted, auditId: entry.id };
  }

  deleteKeyedRecordsByPrefixExcept(prefix: string, keepKeys: string[]): number {
    this.allow("waz.memory.delete");
    const safePrefix = this.validateKey(prefix);
    if (!safePrefix) {
      throw new ValidationError("memory key prefix is required");
    }
    const keep = new Set(keepKeys.map((k) => this.validateKey(k)).filter(Boolean));
    const rows = this.db
      .prepare<[number, string], { id: string; key: string }>(
        "SELECT id, key FROM memory_records WHERE key IS NOT NULL AND substr(key, 1, ?) = ?",
      )
      .all(safePrefix.length, safePrefix);
    const stale = rows.filter((r) => !keep.has(r.key));
    if (stale.length === 0) return 0;

    const remove = this.db.transaction((ids: string[]) => {
      const stmt = this.db.prepare<[string]>("DELETE FROM memory_records WHERE id = ?");
      for (const id of ids) stmt.run(id);
    });
    remove(stale.map((r) => r.id));
    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "waz.memory.delete",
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

  /**
   * Best-effort embed-and-store for one record (ADR-0023). Never
   * throws; failures are audit-logged with metadata only. The
   * record content is the only payload — the audit detail records
   * model + dim + byte count, never the vector or the source text.
   */
  async ensureEmbedding(recordId: string, contentOverride?: string): Promise<boolean> {
    if (!this.embeddingCfg.enabled) return false;
    if (!this.embedder?.isConfigured()) return false;
    this.allow("waz.memory.embed.write");
    let content = contentOverride;
    if (!content) {
      const row = this.db
        .prepare<[string], { content: string }>(
          "SELECT content FROM memory_records WHERE id = ?",
        )
        .get(recordId);
      if (!row) return false;
      content = row.content;
    }
    try {
      const { vectors, model, dim } = await this.embedder.embed({
        texts: [content],
        model: this.embeddingCfg.model,
        timeoutMs: this.embeddingCfg.timeoutMs,
      });
      const vec = vectors[0];
      if (!vec || vec.length === 0) return false;
      if (this.embeddingCfg.dim > 0 && dim !== this.embeddingCfg.dim) {
        // Configured dim mismatch — reject to keep similarity math
        // honest. Audit-logged so the operator can surface a misconfig.
        auditAction(this.audit, {
          actor: ACTOR,
          actionClass: "waz.memory.embed.write",
          target: `memory:${recordId}`,
          outcome: "failure",
          detail: {
            op: "embed",
            reason: "dim-mismatch",
            expectedDim: this.embeddingCfg.dim,
            actualDim: dim,
            model,
          },
        });
        return false;
      }
      const now = new Date().toISOString();
      this.db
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
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.embed.write",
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
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.embed.write",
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
  getEmbedding(recordId: string): { model: string; dim: number; vector: number[] } | null {
    this.allow("waz.memory.embed.read");
    const row = this.db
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
  listIdsMissingEmbedding(model: string, limit = 1_000): string[] {
    this.allow("waz.memory.embed.read");
    const n = clampInt(limit, 1, 10_000);
    const rows = this.db
      .prepare<[string, number], { id: string }>(
        "SELECT r.id FROM memory_records r " +
          "LEFT JOIN memory_embeddings e ON e.record_id = r.id " +
          "WHERE e.record_id IS NULL OR e.model != ? " +
          "ORDER BY r.updated_at DESC LIMIT ?",
      )
      .all(model, n);
    return rows.map((r) => r.id);
  }

  /**
   * Retrieve memory records relevant to a query. Best-effort: case-
   * insensitive substring match on `content` and `key`, ranked by
   * salience + recency. Records with `includeRecent` also surface
   * the freshest N regardless of keyword hits — so a brand-new
   * "remember this" note shows up on the very next turn.
   */
  retrieve(query: MemoryRetrievalQuery): MemoryRecord[] {
    return this.retrieveInternal(query, null);
  }

  /**
   * Async variant that pulls in semantic similarity (ADR-0023). The
   * chat service calls this; legacy callers and tests keep using
   * `retrieve()` and get the lexical-only path.
   */
  async retrieveWithSemantics(query: MemoryRetrievalQuery): Promise<MemoryRecord[]> {
    let queryVector: number[] | null = null;
    if (
      this.embeddingCfg.enabled &&
      this.embedder?.isConfigured() &&
      typeof query.queryText === "string" &&
      query.queryText.trim().length > 0
    ) {
      try {
        const { vectors, dim } = await this.embedder.embed({
          texts: [query.queryText.slice(0, 2_000)],
          model: this.embeddingCfg.model,
          timeoutMs: this.embeddingCfg.timeoutMs,
        });
        const v = vectors[0];
        if (v && v.length > 0 && (!this.embeddingCfg.dim || dim === this.embeddingCfg.dim)) {
          queryVector = v;
        }
      } catch {
        queryVector = null;
      }
    }
    return this.retrieveInternal(query, queryVector);
  }

  private retrieveInternal(
    query: MemoryRetrievalQuery,
    queryVector: number[] | null,
  ): MemoryRecord[] {
    this.allow("waz.memory.read");
    const limit = clampInt(query.limit ?? 12, 1, 64);
    const keywords = (query.keywords ?? [])
      .map((k) => (typeof k === "string" ? k.trim().toLowerCase() : ""))
      .filter((k) => k.length >= 2)
      .slice(0, 12);
    const kinds = (query.kinds ?? []).filter((k) => VALID_KINDS.has(k));

    let rows = this.db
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
    const cosineWeight = this.embeddingCfg.cosineWeight;
    const cosineByRecord = new Map<string, number>();
    if (queryVector && rows.length > 0) {
      const ids = rows.map((r) => r.id);
      const placeholders = ids.map(() => "?").join(",");
      const embRows = this.db
        .prepare<unknown[], EmbeddingRow>(
          `SELECT record_id, model, dim, vector, created_at FROM memory_embeddings ` +
            `WHERE model = ? AND record_id IN (${placeholders})`,
        )
        .all(this.embeddingCfg.model, ...ids);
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
      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE memory_records SET last_used_at = ? WHERE id IN (${placeholders})`,
        )
        .run(now, ...ids);
    }
    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "waz.memory.read",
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

  upsertSource(input: UpsertMemorySourceInput): MemorySourceSummary {
    this.allow("waz.memory.write");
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
    this.db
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
    return this.requireSource(kind, externalId);
  }

  getSource(kind: string, externalId: string): MemorySourceSummary | null {
    this.allow("waz.memory.read");
    const row = this.db
      .prepare<[string, string], SourceRow>(
        "SELECT id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error " +
          "FROM memory_sources WHERE kind = ? AND external_id = ?",
      )
      .get(kind, externalId);
    return row ? toSourceSummary(row) : null;
  }

  listSourcesByKind(kind: string): MemorySourceSummary[] {
    this.allow("waz.memory.read");
    const rows = this.db
      .prepare<[string], SourceRow>(
        "SELECT id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error " +
          "FROM memory_sources WHERE kind = ? ORDER BY processed_at DESC",
      )
      .all(kind);
    return rows.map(toSourceSummary);
  }

  listAllSources(): MemorySourceSummary[] {
    this.allow("waz.memory.read");
    const rows = this.db
      .prepare<[], SourceRow>(
        "SELECT id, kind, external_id, external_revision, external_modified_at, label, summary, byte_size, processed_at, error " +
          "FROM memory_sources ORDER BY processed_at DESC",
      )
      .all();
    return rows.map(toSourceSummary);
  }

  countRecordsBySource(source: MemoryRecordSource): number {
    this.allow("waz.memory.read");
    const row = this.db
      .prepare<[string], { count: number }>(
        "SELECT COUNT(*) AS count FROM memory_records WHERE source = ?",
      )
      .get(source);
    return Number(row?.count ?? 0);
  }

  /** Convenience used by the route layer. */
  requireRecord(id: string, auditIdForError?: string): MemoryRecord {
    const row = this.get(id);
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

  private requireSource(kind: string, externalId: string): MemorySourceSummary {
    const s = this.getSource(kind, externalId);
    if (!s) {
      throw new Error(`Internal: memory source ${kind}:${externalId} not found after upsert`);
    }
    return s;
  }

  private validateKind(raw: MemoryRecordKind): MemoryRecordKind {
    if (!VALID_KINDS.has(raw)) {
      throw new ValidationError(`Unknown memory kind: ${String(raw)}`);
    }
    return raw;
  }

  private validateSource(raw: MemoryRecordSource): MemoryRecordSource {
    if (!VALID_SOURCES.has(raw)) {
      throw new ValidationError(`Unknown memory source: ${String(raw)}`);
    }
    return raw;
  }

  private validateContent(raw: string): string {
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

  private validateLabel(raw: string): string {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (trimmed.length > MAX_LABEL_CHARS) {
      return trimmed.slice(0, MAX_LABEL_CHARS);
    }
    return trimmed;
  }

  private validateKey(raw: string | null | undefined): string | null {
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

  private allow(actionClass: string): void {
    assertMemoryAllow(actionClass, "memory");
  }
}

function toRecord(row: MemoryRow): MemoryRecord {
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

function toSourceSummary(row: SourceRow): MemorySourceSummary {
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
function cosine(a: number[], b: number[]): number {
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clampInt(value: number, min: number, max: number): number {
  const trunc = Math.trunc(value);
  if (!Number.isFinite(trunc)) return min;
  return Math.min(Math.max(trunc, min), max);
}
