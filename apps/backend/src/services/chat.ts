import type { ChatResponse, FocusCard } from "@labz/contracts";

import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, ValidationError } from "../errors.js";
import type { LlmProvider } from "../providers/openai.js";

import type { AuditLog } from "./audit.js";
import {
  buildChatSystemPrompt,
  describeChatPromptContext,
  FOUNDATION_TEST_SYSTEM_PROMPT_ID,
} from "./prompts/chat.js";
import type { ChatRouterService } from "./chat-router/index.js";
import { directIdentityReply, expandIdentityKeywords } from "./identity.js";
import type { PeopleMemoryService } from "./people/index.js";
import type { PersonalContextService } from "./personal-context.js";
import type { ConversationService } from "./memory/conversation.js";
import type { MemoryExtractionService } from "./memory/extraction.js";
import type { MemoryStoreService } from "./memory/store.js";
import type { SessionSummarizerService } from "./memory/summarizer.js";
import type { PersonalContextBootstrapService } from "./memory/context-bootstrap.js";
import { auditAction, authorize } from "./permissions.js";

const MAX_PROMPT_CHARS = 4_000;
const ACTION_CLASS = "labz.chat.test";
const GENERAL_CONTEXT_BOOT_WAIT_MS = 2_000;
const PERSONAL_CONTEXT_BOOT_WAIT_MS = 8_000;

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
 *   - Personal context is Labeeb's own — retrieved memory is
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
  /**
   * Two-pass chat router (optional). When configured, runs in
   * parallel-ish with memory retrieval to gather a structured tool
   * result (Gmail compose preview, calendar upcoming, memory search)
   * that the frontend renders in the Focus Panel. Failures here are
   * non-fatal — chat reply still goes through.
   */
  chatRouter?: ChatRouterService | null;
  /**
   * People-memory service (services/people/). When set, every chat
   * call carries a roster of known people in the system prompt, and
   * per-turn references inject a focused profile + tone packet.
   * Optional — older tests omit it.
   */
  peopleMemory?: PeopleMemoryService | null;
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
  private readonly chatRouter: ChatRouterService | null;
  private readonly peopleMemory: PeopleMemoryService | null;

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
    this.chatRouter = deps.chatRouter ?? null;
    this.peopleMemory = deps.peopleMemory ?? null;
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
    // Risk-classify — root CLAUDE.md §5.2 / docs/risk-model.
    const outcome = authorize({ kind: "user", id: "labeeb" }, ACTION_CLASS);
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
    const identityReply = directIdentityReply(prompt);

    if (!identityReply && !this.provider.isConfigured()) {
      throw new ServiceUnavailableError(
        "LLM provider not configured. Set OPENAI_API_KEY to enable /api/chat.",
        { provider: this.provider.id },
      );
    }

    // 1) Persist the user turn before calling the LLM so the
    //    conversation log survives even if the LLM call fails.
    const userAppend = this.conversation.append({
      sessionId: input.sessionId,
      role: "user",
      content: prompt,
      surface,
    });
    const sessionId = userAppend.session.id;

    if (identityReply) {
      return this.persistLocalReply({
        action,
        model,
        prompt,
        response: identityReply,
        sessionId,
        surface,
        userMessageId: userAppend.message.id,
        retrievedCount: 0,
        historyCount: 0,
        start,
        target: `identity:${model}`,
        outcome: "success",
        diagnostic: "direct-identity",
      });
    }

    const isPersonalContextQuestion = looksLikePersonalContextQuestion(prompt);

    // 2) Start the personal-context bootstrap if it is not already
    //    running. Personal-context questions wait longer than generic
    //    chat because answering before diary/truth/Gmail readiness is
    //    known creates false "I don't know" responses.
    if (this.contextBootstrap) {
      void this.contextBootstrap.start("chat").catch(() => undefined);
      await this.contextBootstrap.waitForFirstPass(
        isPersonalContextQuestion
          ? PERSONAL_CONTEXT_BOOT_WAIT_MS
          : GENERAL_CONTEXT_BOOT_WAIT_MS,
      );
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

    // 3.5) Two-pass chat router (pass-1 classifier + deterministic
    //      handler). Runs after memory retrieval — failures here are
    //      non-fatal, the chat reply still goes through.
    const routerOutput = this.chatRouter
      ? await safeAsync(() =>
          this.chatRouter!.route({
            prompt,
            model,
            timeoutMs: this.config.llm.openaiTimeoutMs,
          }),
        )
      : null;
    const routerFocus: FocusCard | null = routerOutput?.focus ?? null;
    const routerHint: string = routerOutput?.assistantHint ?? "";

    // 4) Build the per-request system prompt.
    const personal = await this.personalContext.describe();
    const preferences = this.personalContext.listPreferences();
    const session = userAppend.session;
    const peopleRosterBlock = this.peopleMemory?.buildRosterPromptBlock() ?? "";
    const peopleLookup = this.peopleMemory?.lookup(prompt) ?? null;
    const peopleFocusBlock = peopleLookup && this.peopleMemory
      ? this.peopleMemory.buildFocusedPromptBlock(peopleLookup)
      : "";
    const baseSystem = buildChatSystemPrompt(
      describeChatPromptContext(personal, preferences, peopleRosterBlock),
    );
    const memoryBlock = formatMemoryBlock(retrieved);
    const historyBlock = formatHistoryBlock(historyMessages);
    const sessionSummaryBlock = formatSessionSummary(session.summary);
    const contextStatusBlock = formatContextStatusBlock(
      this.contextBootstrap?.readiness() ?? [],
      retrieved.length,
    );
    const routerBlock = routerHint
      ? `Focus Panel side-effect this turn:\n${routerHint}`
      : "";
    const hasPeopleMatch = (peopleLookup?.matches.length ?? 0) > 0;
    const hasStructuredToolRoute = routerOutput !== null && routerOutput.intent !== "none";
    const contextDiagnostic = hasPeopleMatch || hasStructuredToolRoute
      ? null
      : contextDiagnosticForPersonalQuestion(
          isPersonalContextQuestion,
          this.contextBootstrap?.readiness() ?? [],
          retrieved.length,
        );
    if (contextDiagnostic) {
      return this.persistLocalReply({
        action,
        model,
        prompt,
        response: contextDiagnostic,
        sessionId,
        surface,
        userMessageId: userAppend.message.id,
        retrievedCount: retrieved.length,
        historyCount: historyMessages.length,
        start,
        target: `context:${model}`,
        outcome: "partial",
        diagnostic: "personal-context-not-ready",
      });
    }
    const systemPrompt = [
      baseSystem,
      contextStatusBlock,
      peopleFocusBlock,
      memoryBlock,
      historyBlock,
      sessionSummaryBlock,
      routerBlock,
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
      auditAction(this.audit, {
        actor: "backend.services.chat",
        actionClass: action.actionClass,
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
    const auditEntry = auditAction(this.audit, {
      actor: "backend.services.chat",
      actionClass: action.actionClass,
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
      ...(routerFocus ? { focus: routerFocus } : {}),
    };
  }

  private persistLocalReply(input: {
    action: ReturnType<typeof authorize>["action"];
    model: string;
    prompt: string;
    response: string;
    sessionId: string;
    surface: string;
    userMessageId: string;
    retrievedCount: number;
    historyCount: number;
    start: number;
    target: string;
    outcome: "success" | "partial";
    diagnostic: string;
  }): ChatResponse {
    const assistantAppend = this.conversation.append({
      sessionId: input.sessionId,
      role: "assistant",
      content: input.response,
      surface: input.surface,
    });
    const latencyMs = Date.now() - input.start;
    const auditEntry = auditAction(this.audit, {
      actor: "backend.services.chat",
      actionClass: input.action.actionClass,
      target: input.target,
      outcome: input.outcome,
      detail: {
        systemPromptId: FOUNDATION_TEST_SYSTEM_PROMPT_ID,
        promptChars: input.prompt.length,
        responseChars: input.response.length,
        latencyMs,
        sessionId: input.sessionId,
        userMessageId: input.userMessageId,
        assistantMessageId: assistantAppend.message.id,
        memoryRecords: input.retrievedCount,
        contextSources: this.contextBootstrap?.readiness().map((s) => ({
          id: s.id,
          state: s.state,
          indexedRecords: s.indexedRecords,
        })) ?? [],
        historyMessages: input.historyCount,
        diagnostic: input.diagnostic,
      },
    });
    return {
      auditId: auditEntry.id,
      model: input.model,
      content: input.response,
      latencyMs,
      timestamp: auditEntry.timestamp,
      sessionId: input.sessionId,
      userMessageId: input.userMessageId,
      assistantMessageId: assistantAppend.message.id,
      memoryUsed: input.retrievedCount,
    };
  }
}

function formatMemoryBlock(records: { kind: string; content: string; source: string; sourceLabel: string }[]): string {
  if (records.length === 0) return "";
  const lines = ["What you remember about Labeeb (durable memory; quote freely when useful):"];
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
    const role = m.role === "user" ? "Labeeb" : m.role === "assistant" ? "Labz" : m.role;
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
      "If Labeeb asks a personal question and no memory records were retrieved, do not claim the fact is absent. Distinguish empty memory from unavailable, still-loading, or failed sources.",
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
  const personalLookup = looksLikePersonalContextQuestion(prompt);
  const tokens = prompt.match(/[A-Za-z0-9_']+/g) ?? [];
  for (const token of tokens) {
    const raw = token.toLowerCase().replace(/^'+|'+$/g, "");
    const minLen = personalLookup ? 2 : 4;
    if (raw.length < minLen) continue;
    if (STOPWORDS.has(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= 12) break;
  }
  // Pronoun-collapse: under the AI-Labeeb identity frame, "your high
  // school" and "our high school" are the same retrieval as "Labeeb's
  // high school". Adding the canonical anchor lets the keyword
  // ranker surface records that name Labeeb explicitly when the
  // prompt only uses a pronoun. Kept tiny on purpose — see
  // `expandIdentityKeywords` for why.
  for (const anchor of expandIdentityKeywords(prompt)) {
    if (seen.has(anchor)) continue;
    seen.add(anchor);
    out.push(anchor);
    if (out.length >= 14) break;
  }
  return out;
}

export function looksLikePersonalContextQuestion(prompt: string): boolean {
  const text = prompt.trim().toLowerCase();
  if (!text) return false;
  // First-person ("my", "me", "I"), shared ("we", "us", "our", "ours"),
  // AND second-person ("you", "your", "yours", "yourself") — because
  // Labz is AI Labeeb, "your high school" addressed to Labz is a Labeeb-
  // memory question. The identity-resolution rule lives in
  // `services/identity.ts` and the chat system prompt; this regex is
  // the upstream gate that lets retrieval treat these as personal.
  if (/\b(my|me|i|we|us|our|ours|your|yours|yourself|labeeb|diary|memory|remember|relationship|friend|family|mom|dad|sister|brother|partner|wife|girlfriend|boyfriend|school|college|university|priority|priorities|care|working|worked)\b/.test(text)) {
    return true;
  }
  if (/\b(who|what)\s+(do|did)\s+(i|you|we)\s+(know|meet|mention|talk)\b/.test(text)) {
    return true;
  }
  const identity = prompt.trim().match(/^who\s+(?:is|are|was|were)\s+([A-Za-z][A-Za-z'-]{1,24})\b/i);
  if (identity) {
    const target = identity[1]!.toLowerCase();
    return !GENERIC_WHO_TARGETS.has(target);
  }
  return false;
}

function contextDiagnosticForPersonalQuestion(
  isPersonalContextQuestion: boolean,
  sources: Array<{ label: string; state: string; reason: string }>,
  retrievedCount: number,
): string | null {
  if (!isPersonalContextQuestion || retrievedCount > 0 || sources.length === 0) {
    return null;
  }
  const blocked = sources.filter((s) =>
    [
      "loading",
      "not-configured",
      "not-connected",
      "scope-missing",
      "error",
      "partial",
      "empty",
    ].includes(s.state),
  );
  if (blocked.length === 0) return null;
  const loading = blocked.filter((s) => s.state === "loading");
  if (loading.length > 0) {
    return `I'm still loading Labeeb's personal context (${loading.map((s) => s.label).join(", ")}). I won't answer that from generic knowledge; ask again once the memory layer is ready.`;
  }
  const details = blocked
    .map((s) => `${s.label}: ${s.reason || s.state}`)
    .slice(0, 3)
    .join("; ");
  return `I don't have that memory loaded yet because Labeeb's memory sources are not fully available: ${details}. I'm not treating this as an unknown fact.`;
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
  "doesn't", "don't", "won't", "can't", "didn't", "isn't", "who", "how", "why",
  "is", "am", "are", "was", "were", "did", "you", "the", "and", "for", "of",
  "a", "an", "in", "on", "to",
]);

const GENERIC_WHO_TARGETS = new Set([
  "the",
  "a",
  "an",
  "president",
  "prime",
  "minister",
  "ceo",
  "founder",
  "owner",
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
