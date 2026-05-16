import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, ValidationError } from "../errors.js";
import type { SpeechProvider } from "../providers/openai-speech.js";

import type { AuditLog } from "./audit.js";
import { authorize } from "./permissions.js";

const ACTION_CLASS = "waz.voice.speak";

export interface VoiceSpeakInput {
  text: string;
  instructions?: string;
  voice?: string;
  model?: string;
  format?: "mp3" | "wav" | "opus" | "aac" | "flac" | "pcm";
  profileId?: string;
}

export interface VoiceSpeakResult {
  auditId: string;
  audio: Buffer;
  model: string;
  voice: string;
  format: "mp3" | "wav" | "opus" | "aac" | "flac" | "pcm";
  latencyMs: number;
  timestamp: string;
}

/**
 * Voice service (ADR-0020).
 *
 * Thin shell around the SpeechProvider:
 *   1. Validate input.
 *   2. Risk-classify via permissions.authorize.
 *   3. Call the provider.
 *   4. Append a structured audit entry.
 *
 * Hard rules:
 *   - The OpenAI key never leaves the provider module.
 *   - The audit log records metadata only — never the input text and
 *     never the audio bytes. The text is short (greetings, acks); the
 *     audit posture mirrors the chat service redaction stance.
 */
export interface VoiceService {
  speak(input: VoiceSpeakInput): Promise<VoiceSpeakResult>;
  isConfigured(): boolean;
}

export class OpenAiVoiceService implements VoiceService {
  constructor(
    private readonly config: AppConfig,
    private readonly provider: SpeechProvider,
    private readonly audit: AuditLog,
  ) {}

  isConfigured(): boolean {
    return this.provider.isConfigured();
  }

  async speak(input: VoiceSpeakInput): Promise<VoiceSpeakResult> {
    if (!input || typeof input.text !== "string" || input.text.trim().length === 0) {
      throw new ValidationError("text must be a non-empty string");
    }
    const maxChars = this.config.llm.openaiTtsMaxInputChars;
    if (input.text.length > maxChars) {
      throw new ValidationError(`text exceeds ${maxChars} characters`, {
        maxChars,
        actual: input.text.length,
      });
    }
    if (!this.provider.isConfigured()) {
      throw new ServiceUnavailableError(
        "OPENAI_API_KEY is not set; /api/voice/speak is disabled.",
        { provider: this.provider.id },
      );
    }

    const outcome = authorize({ kind: "user", id: "wasif" }, ACTION_CLASS);
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(
        "Voice action no longer authorized at this risk class.",
        { decision: outcome.decision },
      );
    }
    const action = outcome.action;

    const model = (input.model?.trim() || this.config.llm.openaiTtsModel).trim();
    const voice = (input.voice?.trim() || this.config.llm.openaiTtsVoice).trim();
    const format = input.format ?? this.config.llm.openaiTtsFormat;
    const start = Date.now();

    try {
      const result = await this.provider.synthesize({
        text: input.text,
        model,
        voice,
        format,
        instructions: input.instructions,
        timeoutMs: this.config.llm.openaiTtsTimeoutMs,
      });
      const latencyMs = Date.now() - start;

      const entry = this.audit.append({
        actor: "backend.services.voice",
        actionClass: action.actionClass,
        riskClass: action.riskClass,
        reversibility: action.reversibility,
        target: `${this.provider.id}:${result.model}:${result.voice}`,
        outcome: "success",
        detail: {
          textChars: input.text.length,
          audioBytes: result.audio.byteLength,
          format: result.format,
          model: result.model,
          voice: result.voice,
          profileId: input.profileId ?? null,
          instructionsChars: input.instructions?.length ?? 0,
          latencyMs,
          // The input text and audio bytes are intentionally NOT
          // stored in the audit detail. The textChars / audioBytes
          // metadata above is enough for inspection.
        },
      });

      return {
        auditId: entry.id,
        audio: result.audio,
        model: result.model,
        voice: result.voice,
        format: result.format,
        latencyMs,
        timestamp: entry.timestamp,
      };
    } catch (err) {
      this.audit.append({
        actor: "backend.services.voice",
        actionClass: action.actionClass,
        riskClass: action.riskClass,
        reversibility: action.reversibility,
        target: `${this.provider.id}:${model}:${voice}`,
        outcome: "failure",
        detail: {
          textChars: input.text.length,
          format,
          model,
          voice,
          profileId: input.profileId ?? null,
          latencyMs: Date.now() - start,
          errorName: err instanceof Error ? err.name : "unknown",
          errorMessage: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
  }
}
