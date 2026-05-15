import type {
  GmailDraftSuggestRequest,
  GmailDraftSuggestResponse,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import {
  ServiceUnavailableError,
  UpstreamError,
  ValidationError,
} from "../errors.js";
import {
  GOOGLE_SCOPE_GMAIL_MODIFY,
  GmailClient,
  GoogleOAuthClient,
  OAuthUpstreamError,
  hasGmailReadAccess,
} from "../providers/google/index.js";
import type { LlmProvider } from "../providers/openai.js";

import type { AuditLog } from "./audit.js";
import {
  buildDraftSystemPrompt,
  DRAFT_SUGGEST_SYSTEM_PROMPT_ID,
  summarizePreferencesForPrompt,
} from "./gmail-draft.system-prompt.js";
import { authorize } from "./permissions.js";
import type { PersonalContextService } from "./personal-context.js";

/**
 * Gmail draft suggestion service (ADR-0011).
 *
 * Reads the source message server-side, builds a conservative system
 * prompt, calls the LlmProvider, and returns a plain-text reply body
 * for Wasif to review and edit before the existing ADR-0006 send
 * pipeline takes over.
 *
 * Discipline:
 *   - Original body, generated body, and any user hint are NEVER
 *     written to the audit log — only character lengths and timings.
 *   - When `OPENAI_API_KEY` is missing or the provider fails, the
 *     route surfaces a typed envelope. The frontend falls back to a
 *     deterministic template draft.
 *   - Rate-limited per process (10 calls / rolling 60s).
 */

const MAX_HINT_LENGTH = 1_000;
const MAX_ORIGINAL_PROMPT_BODY_CHARS = 8_000;
const MAX_CURRENT_DRAFT_CHARS = 8_000;
const SUGGEST_RATE_WINDOW_MS = 60_000;
const SUGGEST_RATE_MAX = 10;

export interface GmailDraftSuggestDependencies {
  config: AppConfig;
  provider: LlmProvider;
  oauth: GoogleOAuthClient | null;
  gmail: GmailClient;
  audit: AuditLog;
  personalContext: PersonalContextService;
}

export class GmailDraftSuggestService {
  private callTimestamps: number[] = [];

  constructor(private readonly deps: GmailDraftSuggestDependencies) {}

  async suggest(
    input: GmailDraftSuggestRequest,
  ): Promise<GmailDraftSuggestResponse> {
    this.allow();
    this.enforceRateLimit();

    if (!input || typeof input !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    const messageId =
      typeof input.messageId === "string" ? input.messageId.trim() : "";
    if (!messageId) {
      throw new ValidationError("messageId is required");
    }
    const userHint =
      typeof input.userHint === "string"
        ? input.userHint.slice(0, MAX_HINT_LENGTH)
        : "";
    const currentDraft =
      typeof input.currentDraft === "string"
        ? input.currentDraft.slice(0, MAX_CURRENT_DRAFT_CHARS)
        : "";
    const isModify = currentDraft.trim().length > 0;

    if (!this.deps.oauth) {
      throw new ServiceUnavailableError(
        "Google OAuth is not configured. Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.",
      );
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError(
        "Google is not connected. Visit /api/google/auth/url to start consent.",
      );
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      throw new ServiceUnavailableError(
        "The stored token does not include the Gmail scope. Re-run consent.",
      );
    }
    if (!this.deps.provider.isConfigured()) {
      throw new ServiceUnavailableError(
        "LLM provider not configured. Set OPENAI_API_KEY to enable draft suggestions.",
        { provider: this.deps.provider.id },
      );
    }

    // Read the source message via the existing surface client. Capped
    // for prompt safety; never logged.
    let original;
    try {
      original = await this.deps.gmail.getMessageDetail(
        tokens.accessToken,
        messageId,
      );
    } catch (err) {
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
    if (!original) {
      throw new ValidationError(`Gmail message "${messageId}" was not found.`);
    }
    const originalBody =
      (original.bodyText || original.snippet || "").slice(
        0,
        MAX_ORIGINAL_PROMPT_BODY_CHARS,
      );

    const personal = await this.deps.personalContext.describe();
    const preferences = summarizePreferencesForPrompt(
      this.deps.personalContext.listPreferences(),
    );
    const systemPrompt = buildDraftSystemPrompt({
      displayName: personal.displayName,
      primaryEmail: personal.primaryEmail,
      senderName: original.from.name,
      senderAddress: original.from.address,
      subject: original.subject,
      originalBody,
      userHint,
      currentDraft,
      preferences,
    });

    const userPrompt = isModify
      ? userHint.trim().length > 0
        ? `Revise the existing draft. Steering hint: ${userHint.trim()}`
        : "Revise the existing draft (apply Wasif's standing preferences)."
      : userHint.trim().length > 0
        ? `Draft the reply. Steering hint: ${userHint.trim()}`
        : "Draft the reply.";

    const start = Date.now();
    try {
      const result = await this.deps.provider.complete({
        systemPrompt,
        userPrompt,
        model: this.deps.config.llm.openaiModel,
        maxOutputTokens: this.deps.config.llm.openaiMaxOutputTokens,
        timeoutMs: this.deps.config.llm.openaiTimeoutMs,
      });
      const latencyMs = Date.now() - start;
      const cleaned = sanitiseDraft(result.content);

      const entry = this.deps.audit.append({
        actor: "backend.services.gmail.draft.suggest",
        actionClass: "google.gmail.draft.suggest",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${messageId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          systemPromptId: DRAFT_SUGGEST_SYSTEM_PROMPT_ID,
          mode: isModify ? "modify" : "draft",
          messageId,
          threadId: original.threadId,
          provider: this.deps.provider.id,
          model: result.model,
          usage: result.usage ?? null,
          latencyMs,
          originalBodyLength: originalBody.length,
          draftBodyLength: cleaned.length,
          currentDraftLength: currentDraft.length,
          userHintLength: userHint.length,
          preferenceCount: preferences.length,
          // Bodies (original + draft + hint + currentDraft) are NEVER stored here.
        },
      });

      return {
        body: cleaned,
        model: result.model,
        provider: this.deps.provider.id,
        latencyMs,
        auditId: entry.id,
        timestamp: entry.timestamp,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      this.deps.audit.append({
        actor: "backend.services.gmail.draft.suggest",
        actionClass: "google.gmail.draft.suggest",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${messageId}`,
        outcome: "failure",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          systemPromptId: DRAFT_SUGGEST_SYSTEM_PROMPT_ID,
          mode: isModify ? "modify" : "draft",
          messageId,
          provider: this.deps.provider.id,
          model: this.deps.config.llm.openaiModel,
          latencyMs,
          originalBodyLength: originalBody.length,
          currentDraftLength: currentDraft.length,
          userHintLength: userHint.length,
          errorName: err instanceof Error ? err.name : "unknown",
          errorMessage:
            err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        },
      });
      throw err;
    }
  }

  private allow(): void {
    const outcome = authorize(
      { kind: "user", id: "wasif" },
      "google.gmail.draft.suggest",
    );
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(
        "Action no longer authorized at low-risk tier.",
        { decision: outcome.decision },
      );
    }
  }

  private enforceRateLimit(): void {
    const now = Date.now();
    this.callTimestamps = this.callTimestamps.filter(
      (t) => now - t < SUGGEST_RATE_WINDOW_MS,
    );
    if (this.callTimestamps.length >= SUGGEST_RATE_MAX) {
      throw new ValidationError(
        `Too many draft-suggest calls (>${SUGGEST_RATE_MAX}/min). Slow down.`,
      );
    }
    this.callTimestamps.push(now);
  }
}

/**
 * Trim leading/trailing whitespace and strip any obvious header lines
 * the model may have prepended despite the system prompt forbidding
 * them ("Subject: ...", "To: ..."). Plain-text body only.
 */
function sanitiseDraft(raw: string): string {
  let text = raw.replace(/\r\n/g, "\n").trim();
  // Remove a leading subject/to/from/cc header block, if present.
  while (/^(Subject|To|From|Cc|Bcc):\s.*$/im.test(text.split("\n", 1)[0] ?? "")) {
    const idx = text.indexOf("\n");
    if (idx < 0) {
      text = "";
      break;
    }
    text = text.slice(idx + 1).trim();
  }
  return text;
}
