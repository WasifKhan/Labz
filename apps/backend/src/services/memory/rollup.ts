import type { DatabaseHandle } from "../../db/index.js";

import type { AuditLog } from "../audit.js";
import { auditAction, authorize } from "../permissions.js";

import type { MemoryStoreService } from "./store.js";
import type { MemoryTask, MemoryTaskOutcome } from "./_task.js";

/**
 * Episodic → durable rollup (ADR-0024).
 *
 * Scans recent user messages, detects phrases that recur across
 * multiple chat sessions inside a configurable window, and promotes
 * each recurring phrase into a durable `theme` memory record via a
 * stable key (`theme.<slug>`). The upsert is idempotent — a second
 * pass that sees the same phrase refreshes `updated_at` and bumps
 * salience capped at `maxPromotedSalience`.
 *
 * Heuristic — not LLM-driven — so it never blocks on an API call.
 * False positives are surfaced as `source: "inferred"` records so
 * Labeeb can revoke them in the memory inspection UI.
 */

const ACTOR = "backend.services.memory.rollup";

export interface RollupConfig {
  windowDays: number;
  minDistinctSessions: number;
  maxMessagesScanned: number;
  promotedSalience: number;
  maxPromotedSalience: number;
  /** Cap on the number of candidates promoted in a single pass. */
  maxPromotionsPerPass?: number;
}

export interface RollupOutcome {
  candidates: number;
  promoted: number;
  refreshed: number;
  messageWindow: number;
}

interface UserMessageRow {
  id: string;
  session_id: string;
  content: string;
  created_at: string;
}

interface CandidateAcc {
  phrase: string;
  sessions: Set<string>;
  latestContent: string;
  latestAt: string;
}

export class MemoryRollupService {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly config: RollupConfig,
  ) {}

  async run(now: Date = new Date()): Promise<RollupOutcome> {
    this.allow("labz.memory.rollup");
    const since = new Date(now.getTime() - this.config.windowDays * 86_400_000).toISOString();
    const rows = this.db
      .prepare<[string, number], UserMessageRow>(
        "SELECT id, session_id, content, created_at " +
          "FROM conversation_messages " +
          "WHERE role = 'user' AND created_at >= ? " +
          "ORDER BY created_at DESC LIMIT ?",
      )
      .all(since, this.config.maxMessagesScanned);

    const candidates = new Map<string, CandidateAcc>();
    for (const row of rows) {
      const phrases = extractPhrases(row.content);
      for (const phrase of phrases) {
        const acc = candidates.get(phrase) ?? {
          phrase,
          sessions: new Set<string>(),
          latestContent: row.content,
          latestAt: row.created_at,
        };
        acc.sessions.add(row.session_id);
        if (row.created_at > acc.latestAt) {
          acc.latestAt = row.created_at;
          acc.latestContent = row.content;
        }
        candidates.set(phrase, acc);
      }
    }

    let promoted = 0;
    let refreshed = 0;
    const maxPromotions = this.config.maxPromotionsPerPass ?? 16;
    const ranked = [...candidates.values()]
      .filter((c) => c.sessions.size >= this.config.minDistinctSessions)
      .sort((a, b) => b.sessions.size - a.sessions.size)
      .slice(0, maxPromotions);
    for (const c of ranked) {
      const slug = toSlug(c.phrase);
      const key = `theme.${slug}`;
      const before = this.findExistingTheme(key);
      const targetSalience = before
        ? Math.min(
            this.config.maxPromotedSalience,
            (before.salience ?? this.config.promotedSalience) + 5,
          )
        : this.config.promotedSalience;
      const trimmed = trimContent(c.latestContent);
      const record = this.store.upsert({
        kind: "theme",
        key,
        content: `Recurring theme: "${c.phrase}" — ${trimmed}`,
        source: "inferred",
        sourceLabel: `rollup · ${c.phrase} ×${c.sessions.size}`,
        salience: targetSalience,
      });
      if (before && before.id === record.id) refreshed++;
      else promoted++;
    }

    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "labz.memory.rollup",
      target: "memory:rollup",
      outcome: "success",
      detail: {
        op: "run",
        candidates: candidates.size,
        eligible: ranked.length,
        promoted,
        refreshed,
        messageWindow: rows.length,
        windowDays: this.config.windowDays,
      },
    });

    return {
      candidates: candidates.size,
      promoted,
      refreshed,
      messageWindow: rows.length,
    };
  }

  private findExistingTheme(key: string): { id: string; salience: number } | null {
    const row = this.db
      .prepare<[string], { id: string; salience: number }>(
        "SELECT id, salience FROM memory_records WHERE key = ?",
      )
      .get(key);
    return row ?? null;
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "labeeb" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`rollup action no longer authorized: ${actionClass}`);
    }
  }
}

/**
 * `MemoryTask` adapter (ADR-0035). Wraps `MemoryRollupService.run()`
 * in the uniform scheduler contract. Local-only — heuristic scan of
 * SQLite conversation rows; never contacts a third party.
 */
export function rollupMemoryTask(service: MemoryRollupService): MemoryTask {
  return {
    name: "rollup",
    intervalEnvKey: "LABZ_MEMORY_ROLLUP_INTERVAL_MINUTES",
    async run(): Promise<MemoryTaskOutcome> {
      const out = await service.run();
      return {
        candidates: out.candidates,
        promoted: out.promoted,
        refreshed: out.refreshed,
        messageWindow: out.messageWindow,
      };
    },
  };
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "you", "your", "from", "have", "had", "has",
  "are", "was", "were", "but", "not", "all", "any", "can", "could", "would", "should", "did",
  "does", "doing", "what", "when", "where", "which", "who", "why", "how", "about", "into",
  "over", "under", "they", "them", "their", "there", "then", "than", "some", "much", "most",
  "more", "less", "many", "every", "also", "just", "like", "very", "well", "back", "out",
  "now", "tomorrow", "yesterday", "today", "morning", "evening", "night", "okay", "yeah",
  "yes", "thanks", "thank", "please", "going", "want", "need", "got", "get", "make", "made",
  "told", "tell", "say", "said", "see", "look", "think", "feel", "really", "good", "bad",
  "actually", "still", "even", "ever", "never", "always", "right", "wrong", "alright",
]);

function extractPhrases(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 4) return [];
  const tokens = cleaned
    .split(" ")
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  if (tokens.length === 0) return [];
  const phrases = new Set<string>();
  // Unigrams (longer salient single words) — caps the noise floor.
  for (const t of tokens) {
    if (t.length >= 5) phrases.add(t);
  }
  // 2-grams + 3-grams skipping windows that hit stopwords.
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1]!;
    phrases.add(`${a} ${b}`);
    if (i < tokens.length - 2) {
      phrases.add(`${a} ${b} ${tokens[i + 2]}`);
    }
  }
  return [...phrases];
}

function toSlug(phrase: string): string {
  return phrase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function trimContent(s: string): string {
  const cleaned = s.replace(/\s+/g, " ").trim();
  return cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
}
