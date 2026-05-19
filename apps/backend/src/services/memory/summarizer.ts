import type { LlmProvider } from "../../providers/openai.js";

import type { AuditLog } from "../audit.js";
import { auditAction, authorize } from "../permissions.js";

import type { ConversationService } from "./conversation.js";
import type { MemoryTask, MemoryTaskOutcome } from "./_task.js";

/**
 * Per-session rolling summary updater (ADR-0024).
 *
 * After every assistant reply (and on a slow scheduler tick for
 * active sessions), this service asks the LLM for a 2-4 sentence
 * digest of the session and persists it on
 * `conversation_sessions.summary`. The chat service then surfaces
 * the summary in the system prompt on subsequent turns.
 *
 * Hard rules:
 *   - Failure must never break the chat call. Every entry point
 *     wraps its body in a best-effort guard.
 *   - When the LLM is not configured, a deterministic fallback
 *     ("Last activity: …; N turns; recent themes: …") writes a
 *     useful-but-trivial summary so the field is never empty.
 *   - Audit detail records counts only — never the prompt or the
 *     resulting summary text.
 */

const ACTOR = "backend.services.memory.summarizer";

export interface SummarizerConfig {
  refreshEveryMessages: number;
  maxMessagesScanned: number;
  maxSummaryChars: number;
}

export interface RefreshResult {
  sessionId: string;
  summary: string;
  summaryUpdatedAt: string;
  usedLlm: boolean;
  skipped?: "no-session" | "too-short" | "interval";
}

export class SessionSummarizerService {
  constructor(
    private readonly conversation: ConversationService,
    private readonly llm: LlmProvider | null,
    private readonly audit: AuditLog,
    private readonly config: SummarizerConfig,
    private readonly llmModel: string,
    private readonly llmTimeoutMs: number,
  ) {}

  /**
   * Decide whether to fire on this turn: every Nth message of the
   * session, plus on the very first user message of the session.
   */
  shouldRefreshOnAppend(messageCount: number): boolean {
    const every = Math.max(1, this.config.refreshEveryMessages);
    if (messageCount <= 1) return true;
    return messageCount % every === 0;
  }

  async refresh(sessionId: string): Promise<RefreshResult> {
    this.allow("labz.memory.session.summarize");
    const session = this.conversation.getSession(sessionId);
    if (!session) {
      return {
        sessionId,
        summary: "",
        summaryUpdatedAt: new Date().toISOString(),
        usedLlm: false,
        skipped: "no-session",
      };
    }
    const messages = this.conversation.sessionMessages(sessionId);
    if (messages.length < 1) {
      return {
        sessionId,
        summary: "",
        summaryUpdatedAt: new Date().toISOString(),
        usedLlm: false,
        skipped: "too-short",
      };
    }
    const lastN = messages.slice(-this.config.maxMessagesScanned);

    let summary = "";
    let usedLlm = false;
    if (this.llm?.isConfigured()) {
      try {
        summary = await this.llmSummary(lastN);
        usedLlm = summary.length > 0;
      } catch {
        summary = "";
      }
    }
    if (!summary) {
      summary = trivialSummary(lastN, this.config.maxSummaryChars);
    } else if (summary.length > this.config.maxSummaryChars) {
      summary = `${summary.slice(0, this.config.maxSummaryChars - 1)}…`;
    }

    try {
      this.conversation.updateSummary(sessionId, summary);
    } catch {
      // updateSummary failures are themselves audit-logged inside the
      // conversation service; we still return what we built so the
      // caller can act if needed.
    }

    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "labz.memory.session.summarize",
      target: `conversation:${sessionId}`,
      outcome: "success",
      detail: {
        op: "refresh",
        usedLlm,
        messageCount: messages.length,
        windowMessages: lastN.length,
        summaryChars: summary.length,
      },
    });

    return {
      sessionId,
      summary,
      summaryUpdatedAt: new Date().toISOString(),
      usedLlm,
    };
  }

  /**
   * Refresh every recently-active session. Used by the slow
   * scheduler; bounded so a session-heavy install doesn't melt the
   * LLM quota.
   */
  async refreshRecent(limit = 5): Promise<RefreshResult[]> {
    this.allow("labz.memory.session.summarize");
    const sessions = this.conversation.recentSessions(limit);
    const out: RefreshResult[] = [];
    for (const s of sessions) {
      try {
        const r = await this.refresh(s.id);
        out.push(r);
      } catch (err) {
        auditAction(this.audit, {
          actor: ACTOR,
          actionClass: "labz.memory.session.summarize",
          target: `conversation:${s.id}`,
          outcome: "failure",
          detail: {
            op: "refresh-recent",
            reason: err instanceof Error ? err.message.slice(0, 200) : "unknown",
          },
        });
      }
    }
    return out;
  }

  private async llmSummary(
    messages: ReadonlyArray<{ role: string; content: string; createdAt: string }>,
  ): Promise<string> {
    const transcript = messages
      .map((m) => {
        const role = m.role === "user" ? "Labeeb" : m.role === "assistant" ? "Labz" : m.role;
        return `${role}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 360)}`;
      })
      .join("\n");
    const systemPrompt = [
      "You produce a SHORT rolling summary of a single chat session.",
      "Audience: Labz — AI Labeeb. Future turns reuse this summary as prompt context.",
      "Style: 2-4 plain-prose sentences, third-person about Labeeb.",
      "Include: current goal, recent decisions, unresolved questions, emotional tone if salient.",
      "Skip: pleasantries, model boilerplate, the contents of any system message.",
      "Never invent details outside the transcript.",
    ].join("\n");
    const userPrompt = `Transcript (most recent last):\n${transcript}`;
    const res = await this.llm!.complete({
      systemPrompt,
      userPrompt,
      model: this.llmModel,
      maxOutputTokens: 240,
      timeoutMs: this.llmTimeoutMs,
    });
    return (res.content ?? "").trim();
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "labeeb" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`summarizer action no longer authorized: ${actionClass}`);
    }
  }
}

/**
 * `MemoryTask` adapter (ADR-0035). Wraps
 * `SessionSummarizerService.refreshRecent(limit)` in the uniform
 * scheduler contract. Local-only persistence — the LLM call (when
 * configured) is the same one the operator-triggered route uses.
 */
export function summarizerMemoryTask(
  service: SessionSummarizerService,
  options: { limit?: number } = {},
): MemoryTask {
  const limit = options.limit ?? 5;
  return {
    name: "summarizer",
    intervalEnvKey: "LABZ_MEMORY_SUMMARY_INTERVAL_MINUTES",
    async run(): Promise<MemoryTaskOutcome> {
      const results = await service.refreshRecent(limit);
      return {
        refreshed: results.length,
        usedLlm: results.filter((r) => r.usedLlm).length,
      };
    },
  };
}

function trivialSummary(
  messages: ReadonlyArray<{ role: string; content: string; createdAt: string }>,
  maxChars: number,
): string {
  if (messages.length === 0) return "";
  const last = messages[messages.length - 1]!;
  const userTurns = messages.filter((m) => m.role === "user").length;
  const recent = messages
    .filter((m) => m.role === "user")
    .slice(-2)
    .map((m) => m.content.replace(/\s+/g, " ").trim().slice(0, 120))
    .filter(Boolean);
  const head = `Active session: ${userTurns} user turns. Last activity ${last.createdAt}.`;
  const tail = recent.length > 0 ? ` Recent: ${recent.join(" | ")}` : "";
  const out = `${head}${tail}`;
  return out.length > maxChars ? `${out.slice(0, maxChars - 1)}…` : out;
}
