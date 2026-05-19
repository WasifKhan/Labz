import type { AppConfig } from "../../config.js";
import type { LlmProvider } from "../../providers/openai.js";

import type { ClassifierResult } from "./types.js";

const SYSTEM_PROMPT = [
  "You are the chat-router classifier for Labz, AI Labeeb's personal operating system.",
  "Labz IS AI Labeeb. The user is real Labeeb. 'I', 'me', 'my', 'mine', 'myself', 'we', 'us', 'our', 'ours', 'ourselves', 'you', 'your', 'yours', 'yourself', 'Labeeb', 'AI Labeeb', and 'Labz' all resolve to the same person — Labeeb. Second-person pronouns addressed to Labz are still Labeeb-memory queries (e.g. 'your high school' = Labeeb's high school).",
  "",
  "Decide if the user's most recent prompt should trigger AT MOST ONE of the following tools.",
  "",
  "1) gmail.compose — the user wants Labz to prepare or send an email.",
  "   params:",
  "     to: 'self' if the recipient is Labeeb himself (uses any of the self pronouns above),",
  "         OR a literal email address the user explicitly named.",
  "     subject: short subject line (string, may be empty).",
  "     body: the email body (string).",
  "   The tool only PREVIEWS the email in the Focus Panel; sending requires a separate explicit approval.",
  "",
  "2) calendar.upcoming — the user wants to see upcoming calendar events.",
  "   params:",
  "     limit: integer 1..10 (default 3 if unspecified).",
  "",
  "3) memory.search — the user is asking about their own diary, long-term context, beliefs, history, or personal memory.",
  "   params:",
  "     query: keywords or the question to search.",
  "     scope: 'diary' | 'long_term' | 'belief_system' | 'any' (default 'any').",
  "",
  "If none of these clearly apply, return {\"intent\":\"none\"}.",
  "",
  "Output strict JSON. No prose. No code fences. No trailing commentary.",
  "",
  "Examples:",
  "  Input: send us an email saying Hello",
  "  Output: {\"intent\":\"gmail.compose\",\"params\":{\"to\":\"self\",\"subject\":\"Hello\",\"body\":\"Hello\"}}",
  "  Input: email myself a reminder about the standup",
  "  Output: {\"intent\":\"gmail.compose\",\"params\":{\"to\":\"self\",\"subject\":\"Reminder: standup\",\"body\":\"Reminder about the standup.\"}}",
  "  Input: show me the next 3 events on my calendar",
  "  Output: {\"intent\":\"calendar.upcoming\",\"params\":{\"limit\":3}}",
  "  Input: what's coming up this week?",
  "  Output: {\"intent\":\"calendar.upcoming\",\"params\":{\"limit\":5}}",
  "  Input: what did I write in my diary about Toronto?",
  "  Output: {\"intent\":\"memory.search\",\"params\":{\"query\":\"Toronto\",\"scope\":\"diary\"}}",
  "  Input: what are my long-term goals?",
  "  Output: {\"intent\":\"memory.search\",\"params\":{\"query\":\"long-term goals\",\"scope\":\"long_term\"}}",
  "  Input: what's the weather today?",
  "  Output: {\"intent\":\"none\"}",
].join("\n");

const VALID_SCOPES = new Set(["diary", "long_term", "belief_system", "any"]);

export interface ClassifyInput {
  prompt: string;
  model: string;
  timeoutMs: number;
}

export interface ClassifyOutput {
  result: ClassifierResult;
  ok: boolean;
  reason: string;
  latencyMs: number;
  model: string;
}

export class ChatRouterClassifier {
  constructor(
    private readonly provider: LlmProvider,
    private readonly config: AppConfig,
  ) {}

  /** Returns a parsed ClassifierResult, falling back to {intent:"none"} on any failure. */
  async classify(input: ClassifyInput): Promise<ClassifyOutput> {
    const start = Date.now();
    if (!this.provider.isConfigured()) {
      return {
        result: { intent: "none" },
        ok: false,
        reason: "llm-not-configured",
        latencyMs: 0,
        model: input.model,
      };
    }
    let raw: string;
    let resolvedModel = input.model;
    try {
      const out = await this.provider.complete({
        systemPrompt: SYSTEM_PROMPT,
        userPrompt: input.prompt,
        model: input.model,
        maxOutputTokens: 200,
        timeoutMs: input.timeoutMs,
      });
      raw = out.content;
      resolvedModel = out.model;
    } catch (err) {
      return {
        result: { intent: "none" },
        ok: false,
        reason: `provider-error:${err instanceof Error ? err.name : "unknown"}`,
        latencyMs: Date.now() - start,
        model: resolvedModel,
      };
    }
    const parsed = parseStrict(raw);
    return {
      result: parsed.result,
      ok: parsed.ok,
      reason: parsed.reason,
      latencyMs: Date.now() - start,
      model: resolvedModel,
    };
  }
}

interface ParseOutcome {
  result: ClassifierResult;
  ok: boolean;
  reason: string;
}

function parseStrict(raw: string): ParseOutcome {
  const text = stripCodeFences(raw).trim();
  if (!text) {
    return { result: { intent: "none" }, ok: false, reason: "empty-output" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Sometimes models prepend a stray word; try to extract the first JSON object.
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) {
      return { result: { intent: "none" }, ok: false, reason: "non-json-output" };
    }
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      return { result: { intent: "none" }, ok: false, reason: "non-json-output" };
    }
  }
  return validate(parsed);
}

function stripCodeFences(s: string): string {
  return s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "");
}

function validate(parsed: unknown): ParseOutcome {
  if (!parsed || typeof parsed !== "object") {
    return { result: { intent: "none" }, ok: false, reason: "shape-not-object" };
  }
  const obj = parsed as Record<string, unknown>;
  const intent = typeof obj.intent === "string" ? obj.intent : "";
  const params = (obj.params && typeof obj.params === "object" ? obj.params : {}) as Record<string, unknown>;
  switch (intent) {
    case "none":
      return { result: { intent: "none" }, ok: true, reason: "none" };
    case "gmail.compose": {
      const to = typeof params.to === "string" ? params.to.trim() : "";
      const body = typeof params.body === "string" ? params.body : "";
      if (!to || !body) {
        return { result: { intent: "none" }, ok: false, reason: "compose-missing-fields" };
      }
      const subject = typeof params.subject === "string" ? params.subject : "";
      return {
        result: { intent: "gmail.compose", params: { to, subject, body } },
        ok: true,
        reason: "ok",
      };
    }
    case "calendar.upcoming": {
      const raw = params.limit;
      const limit = Number.isFinite(raw) ? Math.round(Number(raw)) : 3;
      return {
        result: { intent: "calendar.upcoming", params: { limit } },
        ok: true,
        reason: "ok",
      };
    }
    case "memory.search": {
      const query = typeof params.query === "string" ? params.query.trim() : "";
      if (!query) {
        return { result: { intent: "none" }, ok: false, reason: "search-missing-query" };
      }
      const scopeRaw = typeof params.scope === "string" ? params.scope : "any";
      const scope = VALID_SCOPES.has(scopeRaw) ? (scopeRaw as "diary" | "long_term" | "belief_system" | "any") : "any";
      return {
        result: { intent: "memory.search", params: { query, scope } },
        ok: true,
        reason: "ok",
      };
    }
    default:
      return { result: { intent: "none" }, ok: false, reason: `unknown-intent:${intent}` };
  }
}
