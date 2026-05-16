import { randomUUID } from "node:crypto";

import type {
  ConversationMessage,
  ConversationMessageRole,
  ConversationSession,
} from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";
import { ValidationError } from "../../errors.js";

import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";

/**
 * Persistent conversation log (ADR-0021).
 *
 * Append-only record of every user turn, every assistant reply,
 * and every meaningful widget action. Retention is one year by
 * default; `pruneExpired` is the cleanup hook the chat service
 * calls opportunistically (once per session-open, capped at one
 * pass per process-minute) so the foundation slice does not need
 * a separate background worker.
 *
 * Hard rules:
 *   - Every read / write authorises through `permissions.ts` and
 *     appends a (metadata-only) audit entry. The message body is
 *     never recorded in the audit log — the conversation table is
 *     itself the system of record (root CLAUDE.md §4 + §10).
 *   - The frontend chooses the session id (UUIDv4); the backend
 *     persists what arrives. A fresh request without a session id
 *     mints one and returns it.
 *   - This module never mutates a message after insertion. The
 *     rolling per-session summary lives on the session row and may
 *     be updated separately.
 */

const ACTOR = "backend.services.memory.conversation";
const MAX_MESSAGE_CHARS = 32_000;
const MIN_PRUNE_INTERVAL_MS = 60_000;

const VALID_ROLES: ReadonlySet<ConversationMessageRole> = new Set([
  "user",
  "assistant",
  "system",
  "event",
]);

interface SessionRow {
  id: string;
  surface: string;
  started_at: string;
  last_message_at: string;
  message_count: number;
  summary: string;
  summary_updated_at: string | null;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  surface: string;
  importance: number;
  tags_json: string | null;
  extracted_memory_ids_json: string | null;
  created_at: string;
}

export interface AppendMessageInput {
  sessionId?: string;
  role: ConversationMessageRole;
  content: string;
  surface?: string;
  importance?: number;
  tags?: string[];
  extractedMemoryIds?: string[];
}

export interface AppendMessageResult {
  session: ConversationSession;
  message: ConversationMessage;
}

export class ConversationService {
  private lastPruneAt = 0;

  constructor(
    private readonly db: DatabaseHandle,
    private readonly audit: AuditLog,
    private readonly retentionDays: number,
  ) {}

  /** Append a message, creating the session row on demand. */
  append(input: AppendMessageInput): AppendMessageResult {
    this.allow("waz.conversation.write");
    const role = input.role;
    if (!VALID_ROLES.has(role)) {
      throw new ValidationError(`Unknown conversation role: ${String(role)}`);
    }
    const content = typeof input.content === "string" ? input.content : "";
    if (!content.trim()) {
      throw new ValidationError("conversation message content must be non-empty");
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      throw new ValidationError(
        `conversation message exceeds ${MAX_MESSAGE_CHARS} characters`,
      );
    }
    const sessionId = input.sessionId?.trim() || randomUUID();
    const surface = (input.surface ?? "chat").trim() || "chat";
    const importance = clampInt(input.importance ?? 0, -10, 10);
    const tags = sanitizeTags(input.tags ?? []);
    const extractedMemoryIds = sanitizeIds(input.extractedMemoryIds ?? []);
    const now = new Date().toISOString();

    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare<[string], SessionRow>(
          "SELECT id, surface, started_at, last_message_at, message_count, summary, summary_updated_at " +
            "FROM conversation_sessions WHERE id = ?",
        )
        .get(sessionId);
      if (existing) {
        this.db
          .prepare<[string, number, string]>(
            "UPDATE conversation_sessions SET last_message_at = ?, message_count = ? WHERE id = ?",
          )
          .run(now, (existing.message_count ?? 0) + 1, sessionId);
      } else {
        this.db
          .prepare<[string, string, string, string]>(
            "INSERT INTO conversation_sessions (id, surface, started_at, last_message_at, message_count, summary, summary_updated_at) " +
              "VALUES (?, ?, ?, ?, 1, '', NULL)",
          )
          .run(sessionId, surface, now, now);
      }
      const messageId = randomUUID();
      this.db
        .prepare<
          [
            string,
            string,
            string,
            string,
            string,
            number,
            string,
            string,
            string,
          ]
        >(
          "INSERT INTO conversation_messages (id, session_id, role, content, surface, importance, tags_json, extracted_memory_ids_json, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          messageId,
          sessionId,
          role,
          content,
          surface,
          importance,
          JSON.stringify(tags),
          JSON.stringify(extractedMemoryIds),
          now,
        );
      return messageId;
    });
    const messageId = tx();

    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.conversation.write",
      riskClass: "low",
      reversibility: "reversible",
      target: `conversation:${sessionId}`,
      outcome: "success",
      detail: {
        op: "append",
        role,
        surface,
        importance,
        contentChars: content.length,
        tagCount: tags.length,
      },
    });

    const session = this.requireSession(sessionId);
    const message = this.requireMessage(messageId);
    return { session, message };
  }

  /** Replace the per-session rolling summary text. */
  updateSummary(sessionId: string, summary: string): void {
    this.allow("waz.conversation.write");
    const now = new Date().toISOString();
    this.db
      .prepare<[string, string, string]>(
        "UPDATE conversation_sessions SET summary = ?, summary_updated_at = ? WHERE id = ?",
      )
      .run(summary, now, sessionId);
    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.conversation.write",
      riskClass: "low",
      reversibility: "reversible",
      target: `conversation:${sessionId}`,
      outcome: "success",
      detail: {
        op: "summary",
        summaryChars: summary.length,
      },
    });
  }

  /** Most-recent N messages across all sessions, chronological order. */
  recentMessages(limit: number): ConversationMessage[] {
    this.allow("waz.conversation.read");
    const n = clampInt(limit, 1, 500);
    // `created_at` resolves to a millisecond ISO string; two
    // messages appended in the same tick tie. `rowid` is the
    // SQLite-native monotonic insertion order and breaks the tie
    // deterministically. The migration to Postgres later can keep
    // the same semantics with a SERIAL surrogate column.
    const rows = this.db
      .prepare<[number], MessageRow>(
        "SELECT id, session_id, role, content, surface, importance, tags_json, extracted_memory_ids_json, created_at " +
          "FROM conversation_messages ORDER BY created_at DESC, rowid DESC LIMIT ?",
      )
      .all(n);
    return rows.map(toMessage).reverse();
  }

  /** Messages for a single session in chronological order. */
  sessionMessages(sessionId: string): ConversationMessage[] {
    this.allow("waz.conversation.read");
    const rows = this.db
      .prepare<[string], MessageRow>(
        "SELECT id, session_id, role, content, surface, importance, tags_json, extracted_memory_ids_json, created_at " +
          "FROM conversation_messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(sessionId);
    return rows.map(toMessage);
  }

  /** Recent sessions sorted by last activity. */
  recentSessions(limit: number): ConversationSession[] {
    this.allow("waz.conversation.read");
    const n = clampInt(limit, 1, 200);
    const rows = this.db
      .prepare<[number], SessionRow>(
        "SELECT id, surface, started_at, last_message_at, message_count, summary, summary_updated_at " +
          "FROM conversation_sessions ORDER BY last_message_at DESC LIMIT ?",
      )
      .all(n);
    return rows.map(toSession);
  }

  getSession(sessionId: string): ConversationSession | null {
    this.allow("waz.conversation.read");
    const row = this.db
      .prepare<[string], SessionRow>(
        "SELECT id, surface, started_at, last_message_at, message_count, summary, summary_updated_at " +
          "FROM conversation_sessions WHERE id = ?",
      )
      .get(sessionId);
    return row ? toSession(row) : null;
  }

  /**
   * Prune messages and sessions older than the retention window.
   * Bounded to at most one pass per `MIN_PRUNE_INTERVAL_MS`; the chat
   * service calls this opportunistically on append. Returns the
   * number of messages removed.
   */
  pruneExpired(now: Date = new Date()): number {
    const ts = now.getTime();
    if (ts - this.lastPruneAt < MIN_PRUNE_INTERVAL_MS) return 0;
    this.lastPruneAt = ts;
    const cutoff = new Date(ts - this.retentionDays * 86_400_000).toISOString();
    const messages = this.db
      .prepare<[string]>("DELETE FROM conversation_messages WHERE created_at < ?")
      .run(cutoff);
    // Drop sessions whose remaining message_count drops to 0.
    this.db
      .prepare(
        "DELETE FROM conversation_sessions WHERE last_message_at < ? AND id NOT IN " +
          "(SELECT DISTINCT session_id FROM conversation_messages)",
      )
      .run(cutoff);
    const removed = messages.changes;
    if (removed > 0) {
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.conversation.write",
        riskClass: "low",
        reversibility: "reversible",
        target: "conversation:*",
        outcome: "success",
        detail: {
          op: "prune",
          removed,
          cutoff,
          retentionDays: this.retentionDays,
        },
      });
    }
    return removed;
  }

  private requireSession(id: string): ConversationSession {
    const session = this.getSession(id);
    if (!session) {
      throw new Error(`Internal: session ${id} not found after upsert`);
    }
    return session;
  }

  private requireMessage(id: string): ConversationMessage {
    const row = this.db
      .prepare<[string], MessageRow>(
        "SELECT id, session_id, role, content, surface, importance, tags_json, extracted_memory_ids_json, created_at " +
          "FROM conversation_messages WHERE id = ?",
      )
      .get(id);
    if (!row) {
      throw new Error(`Internal: message ${id} not found after insert`);
    }
    return toMessage(row);
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`conversation action no longer authorized: ${actionClass}`);
    }
  }
}

function toSession(row: SessionRow): ConversationSession {
  return {
    id: row.id,
    surface: row.surface,
    startedAt: row.started_at,
    lastMessageAt: row.last_message_at,
    messageCount: row.message_count ?? 0,
    summary: row.summary ?? "",
    summaryUpdatedAt: row.summary_updated_at,
  };
}

function toMessage(row: MessageRow): ConversationMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role as ConversationMessageRole,
    content: row.content,
    surface: row.surface,
    importance: row.importance ?? 0,
    tags: safeJsonArray<string>(row.tags_json),
    extractedMemoryIds: safeJsonArray<string>(row.extracted_memory_ids_json),
    createdAt: row.created_at,
  };
}

function safeJsonArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function sanitizeTags(tags: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const v = raw.trim().slice(0, 64);
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= 16) break;
  }
  return out;
}

function sanitizeIds(ids: string[]): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const v = raw.trim();
    if (!v) continue;
    out.push(v.slice(0, 64));
    if (out.length >= 32) break;
  }
  return out;
}

function clampInt(value: number, min: number, max: number): number {
  const trunc = Math.trunc(value);
  if (!Number.isFinite(trunc)) return min;
  return Math.min(Math.max(trunc, min), max);
}
