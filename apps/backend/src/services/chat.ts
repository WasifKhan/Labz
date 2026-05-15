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
import { authorize } from "./permissions.js";

const MAX_PROMPT_CHARS = 4_000;
const ACTION_CLASS = "waz.chat.test";

/**
 * Chat service.
 *
 * Foundation-test only (ADR-0003). The route is thin; this service:
 *   1. Validates input.
 *   2. Risk-classifies the action via permissions.authorize.
 *   3. Calls the configured LLM provider with the checked-in system prompt.
 *   4. Appends a structured audit entry.
 *
 * Hard rules:
 *   - The frontend never sees the API key.
 *   - The prompt body is stored in the audit log (server-side, on
 *     Wasif's own machine) so future inspection works; the request
 *     logger sees only metadata.
 *   - On missing key or upstream failure, the route surfaces a typed
 *     error envelope; the process does not crash.
 */
export interface ChatService {
  send(prompt: string, modelOverride?: string): Promise<ChatResponse>;
}

export class FoundationChatService implements ChatService {
  constructor(
    private readonly config: AppConfig,
    private readonly provider: LlmProvider,
    private readonly audit: AuditLog,
    private readonly personalContext: PersonalContextService,
  ) {}

  async send(prompt: string, modelOverride?: string): Promise<ChatResponse> {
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
      // Foundation-test chat is declared low-risk in the catalog;
      // anything else means the catalog was changed without a
      // matching ADR. Fail closed.
      throw new ServiceUnavailableError(
        "Chat action no longer authorized at this risk class.",
        { decision: outcome.decision },
      );
    }
    const action = outcome.action;
    const model = modelOverride?.trim() || this.config.llm.openaiModel;
    const start = Date.now();

    // Build the system prompt per-request so it carries current
    // identity + integration state (ADR-0007). The personal-context
    // resolver is the single source of truth for both.
    const personal = await this.personalContext.describe();
    const preferences = this.personalContext.listPreferences();
    const systemPrompt = buildChatSystemPrompt(
      describeChatPromptContext(personal, preferences),
    );

    try {
      const result = await this.provider.complete({
        systemPrompt,
        userPrompt: prompt,
        model,
        maxOutputTokens: this.config.llm.openaiMaxOutputTokens,
        timeoutMs: this.config.llm.openaiTimeoutMs,
      });
      const latencyMs = Date.now() - start;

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
          // The full prompt and response are stored ONLY in the audit
          // log (server-side, local) for inspection. The Fastify
          // request logger sees only metadata.
          prompt,
          response: result.content,
        },
      });

      return {
        auditId: auditEntry.id,
        model: result.model,
        content: result.content,
        usage: result.usage,
        latencyMs,
        timestamp: auditEntry.timestamp,
      };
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
          latencyMs: Date.now() - start,
          errorName: err instanceof Error ? err.name : "unknown",
          errorMessage: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
  }
}
