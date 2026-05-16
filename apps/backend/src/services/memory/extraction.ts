import type { LlmProvider } from "../../providers/openai.js";

import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";

import type { MemoryStoreService, MemoryUpsertInput } from "./store.js";

/**
 * Opportunistic memory extraction (ADR-0021).
 *
 * After every assistant reply, this service inspects the latest
 * user turn and asks the LLM to surface durable memory candidates:
 *   - Explicit instructions ("from now on always …", "stop doing …").
 *   - Preferences ("I prefer …", "I hate …").
 *   - Corrections ("no, it's actually …", "you got my name wrong").
 *   - Stable facts ("my sister's name is …", "I work at …").
 *   - Project markers ("I'm working on …", "I'm trying to …").
 *
 * Hard rules:
 *   - The extractor never auto-promotes a candidate to durable
 *     storage without re-running it through `MemoryStoreService.upsert`
 *     (which audit-logs every write).
 *   - If the LLM is not configured, the extractor short-circuits to
 *     a regex-driven fallback that captures the loud-and-clear cases
 *     ("remember that …", "don't ever …", "I prefer …") and skips
 *     everything else.
 *   - Extraction failure must never break the chat call. The chat
 *     service runs this as a best-effort post-step.
 */

const ACTOR = "backend.services.memory.extraction";

export interface ExtractionInput {
  sessionId: string;
  userMessageId: string;
  userText: string;
  assistantText: string;
  defaultSalience: number;
  maxRecordChars: number;
}

export interface ExtractedCandidate {
  kind: MemoryUpsertInput["kind"];
  key: string | null;
  content: string;
  source: MemoryUpsertInput["source"];
  salience: number;
}

export class MemoryExtractionService {
  constructor(
    private readonly store: MemoryStoreService,
    private readonly llm: LlmProvider | null,
    private readonly audit: AuditLog,
    private readonly llmModel: string,
    private readonly llmTimeoutMs: number,
  ) {}

  /**
   * Extract candidates and write any that pass the validity gate.
   * Returns the list of record ids actually persisted so the chat
   * service can stitch them onto the user message row.
   */
  async extract(input: ExtractionInput): Promise<string[]> {
    this.allow("waz.memory.extract");
    const candidates = await this.collectCandidates(input);
    if (candidates.length === 0) return [];

    const writtenIds: string[] = [];
    for (const c of candidates) {
      try {
        const trimmed = c.content.slice(0, input.maxRecordChars);
        const record = this.store.upsert({
          kind: c.kind,
          key: c.key,
          content: trimmed,
          source: c.source,
          sourceMessageId: input.userMessageId,
          sourceLabel: `chat session ${input.sessionId.slice(0, 8)}`,
          salience: c.salience,
        });
        writtenIds.push(record.id);
      } catch {
        // Ignore individual candidate failures — they should never
        // bubble up into the chat reply path.
      }
    }

    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.memory.extract",
      riskClass: "low",
      reversibility: "reversible",
      target: `conversation:${input.sessionId}`,
      outcome: "success",
      detail: {
        op: "extract",
        candidates: candidates.length,
        written: writtenIds.length,
        userMessageId: input.userMessageId,
      },
    });
    return writtenIds;
  }

  private async collectCandidates(
    input: ExtractionInput,
  ): Promise<ExtractedCandidate[]> {
    if (this.llm?.isConfigured()) {
      try {
        const candidates = await this.llmCandidates(input);
        if (candidates.length > 0) return candidates;
      } catch {
        // Fall through to the regex fallback.
      }
    }
    return regexCandidates(input);
  }

  private async llmCandidates(input: ExtractionInput): Promise<ExtractedCandidate[]> {
    const systemPrompt = [
      "You extract durable memory candidates from a single user turn in a personal-AI conversation.",
      "Output STRICT JSON: {\"candidates\":[{\"kind\":\"...\",\"key\":\"...\"|null,\"content\":\"...\",\"salience\":0..100}]}.",
      "kind ∈ {fact, preference, correction, instruction, theme, project, relationship, note}.",
      "Only emit candidates that are STABLE across future conversations.",
      "Skip pleasantries, transient questions, and one-off asks.",
      "Quote the user's intent in 1-2 sentences. Keep `content` under 240 chars.",
      "Use `key` as a stable dotted slug when the candidate is a structured preference",
      " (e.g. \"voice.tone\", \"jobs.target.role\"); otherwise emit null.",
      "Salience: 80+ for explicit \"remember this\", 60-79 for stable preferences,",
      " 40-59 for inferred patterns, <40 for soft signals (and consider dropping those).",
      "If nothing qualifies, return {\"candidates\":[]}.",
    ].join("\n");

    const userPrompt = [
      `USER:\n${input.userText.slice(0, 2_000)}`,
      `ASSISTANT (context, not a memory source):\n${input.assistantText.slice(0, 1_200)}`,
    ].join("\n\n");

    const res = await this.llm!.complete({
      systemPrompt,
      userPrompt,
      model: this.llmModel,
      maxOutputTokens: 384,
      timeoutMs: this.llmTimeoutMs,
    });
    const content = res.content?.trim() ?? "";
    if (!content) return [];

    let parsed: unknown;
    try {
      const json = extractJsonObject(content);
      parsed = JSON.parse(json);
    } catch {
      return [];
    }
    if (!parsed || typeof parsed !== "object") return [];
    const candidates = (parsed as { candidates?: unknown }).candidates;
    if (!Array.isArray(candidates)) return [];

    const out: ExtractedCandidate[] = [];
    for (const raw of candidates) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const kind = typeof r.kind === "string" ? r.kind : "";
      const content = typeof r.content === "string" ? r.content.trim() : "";
      if (!content || !isValidKind(kind)) continue;
      const key =
        typeof r.key === "string" && r.key.trim() ? r.key.trim().slice(0, 120) : null;
      const salienceRaw = typeof r.salience === "number" ? r.salience : input.defaultSalience;
      out.push({
        kind: kind as ExtractedCandidate["kind"],
        key,
        content,
        source: "user",
        salience: clampInt(salienceRaw, 0, 100),
      });
    }
    return out.slice(0, 8);
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`extraction action no longer authorized: ${actionClass}`);
    }
  }
}

const REGEX_RULES: Array<{
  pattern: RegExp;
  kind: ExtractedCandidate["kind"];
  salience: number;
  preface: string;
}> = [
  { pattern: /\b(remember\s+(that|this)|note\s+that|always|from now on)\b/i, kind: "instruction", salience: 80, preface: "Standing instruction:" },
  { pattern: /\b(don'?t|do not|stop|never)\s+\w+/i, kind: "correction", salience: 80, preface: "Avoid:" },
  { pattern: /\b(i\s+(prefer|like|love|hate|always|never))\b/i, kind: "preference", salience: 65, preface: "Preference:" },
  { pattern: /\b(my (name|wife|partner|mother|father|sister|brother|son|daughter|company|employer|address|phone|birthday|dog|cat) is|i live in|i work at)\b/i, kind: "fact", salience: 70, preface: "Fact:" },
  { pattern: /\b(i'?m (working on|trying to|planning to|building|launching))\b/i, kind: "project", salience: 60, preface: "Project:" },
];

function regexCandidates(input: ExtractionInput): ExtractedCandidate[] {
  const out: ExtractedCandidate[] = [];
  const text = input.userText.trim();
  if (text.length < 8) return out;
  for (const rule of REGEX_RULES) {
    if (rule.pattern.test(text)) {
      out.push({
        kind: rule.kind,
        key: null,
        content: `${rule.preface} ${text.slice(0, 240)}`,
        source: "user",
        salience: rule.salience,
      });
    }
    if (out.length >= 4) break;
  }
  return out;
}

function isValidKind(s: string): boolean {
  return [
    "fact",
    "preference",
    "correction",
    "instruction",
    "theme",
    "project",
    "relationship",
    "note",
  ].includes(s);
}

function extractJsonObject(raw: string): string {
  // Tolerant: LLMs sometimes wrap JSON in ```json ... ``` fences.
  const fenced = raw.match(/```(?:json)?\s*([\s\S]+?)```/i);
  const body = fenced ? fenced[1] ?? raw : raw;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return raw;
  return body.slice(start, end + 1);
}

function clampInt(value: number, min: number, max: number): number {
  const trunc = Math.trunc(value);
  if (!Number.isFinite(trunc)) return min;
  return Math.min(Math.max(trunc, min), max);
}
