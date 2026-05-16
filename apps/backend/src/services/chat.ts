import type { ChatResponse } from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, ValidationError } from "../errors.js";
import type { LlmProvider } from "../providers/openai.js";

import type { AuditLog } from "./audit.js";
import {
  buildChatSystemPrompt,
  describeChatPromptContext,
  FOUNDATION_TEST_SYSTEM_PROMPT_ID,
} from "./chat.system-prompt.js";
import type { PersonalContextService } from "./personal-context.js";
import type { ConversationService } from "./memory/conversation.js";
import type { MemoryExtractionService } from "./memory/extraction.js";
import type { MemoryStoreService } from "./memory/store.js";
import type { SessionSummarizerService } from "./memory/summarizer.js";
import type { PersonalContextBootstrapService } from "./memory/context-bootstrap.js";
import { authorize } from "./permissions.js";

const MAX_PROMPT_CHARS = 4_000;
const ACTION_CLASS = "waz.chat.test";

/**
 * Chat service.
 *
 * Foundation-test only (ADR-0003); now also the integration point
 * for persistent multi-layer memory (ADR-0021).
 *
 * Per request:
 *   1. Validate input.
 *   2. Risk-classify via permissions.authorize.
 *   3. Persist the incoming user turn into the conversation log.
 *   4. Retrieve relevant durable memory + recent history.
 *   5. Build the per-request system prompt including the retrieved
 *      memory + the rolling session summary.
 *   6. Call the configured LLM provider.
 *   7. Persist the assistant turn.
 *   8. Best-effort: run opportunistic memory extraction on the user
 *      turn. Failure here MUST NOT break the reply.
 *   9. Audit-log with metadata (never the prompt body).
 *
 * Hard rules:
 *   - The persistent log is the system of record for chat content;
 *     the audit log records metadata only (root CLAUDE.md §4).
 *   - Personal context is Wasif's own — retrieved memory is
 *     surfaced openly in the prompt without filter-warnings
 *     (root CLAUDE.md §16).
 */
export interface ChatSendInput {
  prompt: string;
  modelOverride?: string;
  sessionId?: string;
  surface?: string;
}

export interface ChatService {
  send(input: ChatSendInput): Promise<ChatResponse>;
}

export interface FoundationChatServiceDeps {
  config: AppConfig;
  provider: LlmProvider;
  audit: AuditLog;
  personalContext: PersonalContextService;
  conversation: ConversationService;
  memoryStore: MemoryStoreService;
  memoryExtraction: MemoryExtractionService | null;
  sessionSummarizer?: SessionSummarizerService | null;
  contextBootstrap?: PersonalContextBootstrapService | null;
}

export class FoundationChatService implements ChatService {
  private readonly config: AppConfig;
  private readonly provider: LlmProvider;
  private readonly audit: AuditLog;
  private readonly personalContext: PersonalContextService;
  private readonly conversation: ConversationService;
  private readonly memoryStore: MemoryStoreService;
  private readonly memoryExtraction: MemoryExtractionService | null;
  private readonly sessionSummarizer: SessionSummarizerService | null;
  private readonly contextBootstrap: PersonalContextBootstrapService | null;

  constructor(deps: FoundationChatServiceDeps) {
    this.config = deps.config;
    this.provider = deps.provider;
    this.audit = deps.audit;
    this.personalContext = deps.personalContext;
    this.conversation = deps.conversation;
    this.memoryStore = deps.memoryStore;
    this.memoryExtraction = deps.memoryExtraction;
    this.sessionSummarizer = deps.sessionSummarizer ?? null;
    this.contextBootstrap = deps.contextBootstrap ?? null;
  }

  async send(input: ChatSendInput): Promise<ChatResponse> {
    const prompt = input.prompt;
    if (typeof prompt !== "string" || prompt.trim().length === 0) {
      throw new ValidationError("prompt must be a non-empty string");
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new ValidationError(
        `prompt exceeds ${MAX_PROMPT_CHARS} characters`,
        { maxChars: MAX_PROMPT_CHARS, actual: prompt.length },
      );
    }
    if (!this.provider.isConfigured()) {
      throw new ServiceUnavailableError(
        "LLM provider not configured. Set OPENAI_API_KEY to enable /api/chat.",
        { provider: this.provider.id },
      );
    }

    // Risk-classify — root CLAUDE.md §5.2 / docs/risk-model.
    const outcome = authorize({ kind: "user", id: "wasif" }, ACTION_CLASS);
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(
        "Chat action no longer authorized at this risk class.",
        { decision: outcome.decision },
      );
    }
    const action = outcome.action;
    const model = input.modelOverride?.trim() || this.config.llm.openaiModel;
    const surface = input.surface?.trim() || "chat";
    const start = Date.now();

    // 1) Persist the user turn before calling the LLM so the
    //    conversation log survives even if the LLM call fails.
    const userAppend = this.conversation.append({
      sessionId: input.sessionId,
      role: "user",
      content: prompt,
      surface,
    });
    const sessionId = userAppend.session.id;

    // 2) Start the personal-context bootstrap if it is not already
    //    running, and wait briefly on the first request. Slow or
    //    broken connectors must not hang chat, but an already-ready
    //    Gmail/Drive corpus should be available before retrieval.
    if (this.contextBootstrap) {
      void this.contextBootstrap.start("chat").catch(() => undefined);
      await this.contextBootstrap.waitForFirstPass(2_000);
    }

    // 3) Retrieve relevant memory + recent history. Best-effort —
    //    any failure here degrades to "no memory" rather than
    //    breaking the chat call. ADR-0023: when embeddings are
    //    enabled, the store also blends cosine similarity into the
    //    rank, so paraphrased queries surface the right records.
    const retrieved =
      (await safeAsync(() =>
        this.memoryStore.retrieveWithSemantics({
          keywords: extractKeywords(prompt),
          queryText: prompt,
          limit: this.config.memory?.maxPromptRecords ?? 12,
          includeRecent: true,
        }),
      )) ?? [];
    const historyMessages = safe(() =>
      this.conversation
        .sessionMessages(sessionId)
        .slice(-(this.config.memory?.maxPromptHistoryMessages ?? 8) - 1)
        .slice(0, -1), // drop the user turn we just appended (it's `userPrompt`)
    ) ?? [];

    // 4) Build the per-request system prompt.
    const personal = await this.personalContext.describe();
    const preferences = this.personalContext.listPreferences();
    const session = userAppend.session;
    const baseSystem = buildChatSystemPrompt(
      describeChatPromptContext(personal, preferences),
    );
    const memoryBlock = formatMemoryBlock(retrieved);
    const historyBlock = formatHistoryBlock(historyMessages);
    const sessionSummaryBlock = formatSessionSummary(session.summary);
    const contextStatusBlock = formatContextStatusBlock(
      this.contextBootstrap?.readiness() ?? [],
      retrieved.length,
    );
    const systemPrompt = [
      baseSystem,
      contextStatusBlock,
      memoryBlock,
      historyBlock,
      sessionSummaryBlock,
    ]
      .filter((s) => s.length > 0)
      .join("\n\n");

    let result;
    try {
      result = await this.provider.complete({
        systemPrompt,
        userPrompt: prompt,
        model,
        maxOutputTokens: this.config.llm.openaiMaxOutputTokens,
        timeoutMs: this.config.llm.openaiTimeoutMs,
      });
    } catch (err) {
      this.audit.append({
        actor: "backend.services.chat",
        actionClass: action.actionClass,
        riskClass: action.riskClass,
        reversibility: action.reversibility,
        target: `${this.provider.id}:${model}`,
        outcome: "failure",
        detail: {
          systemPromptId: FOUNDATION_TEST_SYSTEM_PROMPT_ID,
          promptChars: prompt.length,
          memoryRecords: retrieved.length,
          contextSources: this.contextBootstrap?.readiness().map((s) => ({
            id: s.id,
            state: s.state,
            indexedRecords: s.indexedRecords,
          })) ?? [],
          historyMessages: historyMessages.length,
          sessionId,
          userMessageId: userAppend.message.id,
          latencyMs: Date.now() - start,
          errorName: err instanceof Error ? err.name : "unknown",
          errorMessage: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
    const latencyMs = Date.now() - start;

    // 4) Persist the assistant turn.
    const assistantAppend = this.conversation.append({
      sessionId,
      role: "assistant",
      content: result.content,
      surface,
    });

    // 5) Opportunistic memory extraction. Bestp-effort; never block
    //    on this and never let it bubble into the response.
    let extractedIds: string[] = [];
    if (this.memoryExtraction && (this.config.memory?.extractionEnabled ?? true)) {
      try {
        extractedIds = await this.memoryExtraction.extract({
          sessionId,
          userMessageId: userAppend.message.id,
          userText: prompt,
          assistantText: result.content,
          defaultSalience: this.config.memory?.defaultExtractionSalience ?? 60,
          maxRecordChars: this.config.memory?.maxRecordChars ?? 480,
        });
      } catch {
        extractedIds = [];
      }
    }

    // 6) Audit + opportunistic prune.
    const auditEntry = this.audit.append({
      actor: "backend.services.chat",
      actionClass: action.actionClass,
      riskClass: action.riskClass,
      reversibility: action.reversibility,
      target: `${this.provider.id}:${result.model}`,
      outcome: "success",
      detail: {
        systemPromptId: FOUNDATION_TEST_SYSTEM_PROMPT_ID,
        promptChars: prompt.length,
        responseChars: result.content.length,
        usage: result.usage ?? null,
        latencyMs,
        sessionId,
        userMessageId: userAppend.message.id,
        assistantMessageId: assistantAppend.message.id,
        memoryRecords: retrieved.length,
        contextSources: this.contextBootstrap?.readiness().map((s) => ({
          id: s.id,
          state: s.state,
          indexedRecords: s.indexedRecords,
        })) ?? [],
        historyMessages: historyMessages.length,
        extractedMemoryIds: extractedIds,
      },
    });
    void safe(() => this.conversation.pruneExpired());

    // ADR-0024 — refresh the rolling session summary every Nth
    // turn. Fire-and-forget; never blocks the reply path.
    if (this.sessionSummarizer) {
      const refreshedCount = assistantAppend.session.messageCount;
      if (this.sessionSummarizer.shouldRefreshOnAppend(refreshedCount)) {
        void this.sessionSummarizer.refresh(sessionId).catch(() => undefined);
      }
    }

    return {
      auditId: auditEntry.id,
      model: result.model,
      content: result.content,
      usage: result.usage,
      latencyMs,
      timestamp: auditEntry.timestamp,
      sessionId,
      userMessageId: userAppend.message.id,
      assistantMessageId: assistantAppend.message.id,
      memoryUsed: retrieved.length,
    };
  }
}

function formatMemoryBlock(records: { kind: string; content: string; source: string; sourceLabel: string }[]): string {
  if (records.length === 0) return "";
  const lines = ["What you remember about Wasif (durable memory; quote freely when useful):"];
  for (const r of records) {
    const origin = r.sourceLabel ? ` · ${r.sourceLabel}` : "";
    lines.push(`- [${r.kind}] ${r.content} (source: ${r.source}${origin})`);
  }
  return lines.join("\n");
}

function formatHistoryBlock(messages: Array<{ role: string; content: string }>): string {
  if (messages.length === 0) return "";
  const lines = ["Recent turns in this conversation (most recent last):"];
  for (const m of messages) {
    const role = m.role === "user" ? "Wasif" : m.role === "assistant" ? "Waz" : m.role;
    lines.push(`- ${role}: ${oneLine(m.content)}`);
  }
  return lines.join("\n");
}

function formatSessionSummary(summary: string): string {
  if (!summary) return "";
  return `Rolling summary of this session:\n${summary}`;
}

function formatContextStatusBlock(
  sources: Array<{ id: string; label: string; state: string; indexedRecords: number; reason: string }>,
  retrievedCount: number,
): string {
  if (sources.length === 0) return "";
  const lines = [
    "Personal context source status (use this to explain plumbing failures accurately):",
  ];
  for (const s of sources) {
    lines.push(
      `- ${s.label}: ${s.state}; indexed records: ${s.indexedRecords}; ${oneLine(s.reason)}`,
    );
  }
  if (retrievedCount === 0) {
    lines.push(
      "If Wasif asks a personal question and no memory records were retrieved, do not claim the fact is absent. Distinguish empty memory from unavailable, still-loading, or failed sources.",
    );
  }
  return lines.join("\n");
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, 320);
}

function extractKeywords(prompt: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of prompt.toLowerCase().split(/[^a-z0-9_]+/)) {
    if (raw.length < 4) continue;
    if (STOPWORDS.has(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= 12) break;
  }
  return out;
}

const STOPWORDS = new Set([
  "about", "above", "after", "again", "against", "always", "also", "another", "around",
  "because", "been", "before", "being", "below", "between", "both", "could",
  "does", "doesn", "doing", "done", "down", "during", "each", "either", "even",
  "every", "from", "further", "have", "having", "here", "hers", "herself", "himself",
  "into", "itself", "just", "knew", "know", "later", "more", "most", "much", "must",
  "myself", "never", "next", "none", "ones", "only", "other", "ourselves", "over",
  "really", "should", "since", "some", "still", "such", "than", "that", "their",
  "them", "themselves", "then", "there", "these", "they", "this", "those", "through",
  "today", "tomorrow", "until", "very", "want", "what", "when", "where", "which",
  "while", "with", "without", "would", "yesterday", "yourself", "yourselves",
  "doesn't", "don't", "won't", "can't", "didn't", "isn't",
]);

async function safeAsync<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

function safe<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}
