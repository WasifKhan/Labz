import type { VoiceCheckFeatures, VoiceCheckResponse } from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, ValidationError } from "../errors.js";
import type { SpeechProvider } from "../providers/openai-speech.js";

import type { AuditLog } from "./audit.js";
import { auditAction, authorize } from "./permissions.js";

const SPEAK_ACTION_CLASS = "waz.voice.speak";
const VERIFY_ACTION_CLASS = "waz.voice.verify";
const VOICE_DENIAL_MESSAGE = "Sorry, I only talk to Wasif";
const VOICE_VERIFY_THRESHOLD = 0.67;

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

export interface VoiceVerifyInput {
  features: VoiceCheckFeatures;
  profileId?: string;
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
  verify(input: VoiceVerifyInput): Promise<VoiceCheckResponse>;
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
        "TTS provider credentials are not set; /api/voice/speak is disabled.",
        { provider: this.provider.id },
      );
    }

    const outcome = authorize({ kind: "user", id: "wasif" }, SPEAK_ACTION_CLASS);
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(
        "Voice action no longer authorized at this risk class.",
        { decision: outcome.decision },
      );
    }
    const action = outcome.action;

    const useElevenLabs = this.config.llm.ttsProvider === "elevenlabs";
    const defaultModel = useElevenLabs
      ? this.config.llm.elevenLabsModel
      : this.config.llm.openaiTtsModel;
    const defaultVoice = useElevenLabs
      ? this.config.llm.elevenLabsVoiceId
      : this.config.llm.openaiTtsVoice;
    const defaultTimeoutMs = useElevenLabs
      ? this.config.llm.elevenLabsTimeoutMs
      : this.config.llm.openaiTtsTimeoutMs;
    const model = (input.model?.trim() || defaultModel).trim();
    const voice = (input.voice?.trim() || defaultVoice).trim();
    const format = input.format ?? this.config.llm.openaiTtsFormat;
    const start = Date.now();

    try {
      const result = await this.provider.synthesize({
        text: input.text,
        model,
        voice,
        format,
        instructions: input.instructions,
        timeoutMs: defaultTimeoutMs,
      });
      const latencyMs = Date.now() - start;

      const entry = auditAction(this.audit, {
        actor: "backend.services.voice",
        actionClass: action.actionClass,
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
      auditAction(this.audit, {
        actor: "backend.services.voice",
        actionClass: action.actionClass,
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

  async verify(input: VoiceVerifyInput): Promise<VoiceCheckResponse> {
    const outcome = authorize({ kind: "user", id: "wasif" }, VERIFY_ACTION_CLASS);
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(
        "Voice verification action no longer authorized at this risk class.",
        { decision: outcome.decision },
      );
    }
    const action = outcome.action;
    const profileId = input.profileId?.trim() || null;
    const features = normalizeVoiceFeatures(input.features);
    const verdict = scoreVoiceSimilarity(features);

    const entry = auditAction(this.audit, {
      actor: "backend.services.voice",
      actionClass: action.actionClass,
      target: `waz-voice-profile:${profileId ?? "unknown"}`,
      outcome: verdict.passed ? "success" : "denied",
      detail: {
        score: verdict.score,
        threshold: VOICE_VERIFY_THRESHOLD,
        reason: verdict.reason,
        profileId,
        durationMs: features?.durationMs ?? null,
        sampleRate: features?.sampleRate ?? null,
        voicedRatio: features?.voicedRatio ?? null,
        meanPitchHz: features?.meanPitchHz ?? null,
        pitchStdHz: features?.pitchStdHz ?? null,
        spectralCentroidHz: features?.spectralCentroidHz ?? null,
        spectralRolloffHz: features?.spectralRolloffHz ?? null,
        rmsDb: features?.rmsDb ?? null,
        zeroCrossingRate: features?.zeroCrossingRate ?? null,
        rawAudioStored: false,
      },
    });

    return {
      passed: verdict.passed,
      score: verdict.score,
      threshold: VOICE_VERIFY_THRESHOLD,
      reason: verdict.reason,
      auditId: entry.id,
      message: verdict.passed ? undefined : VOICE_DENIAL_MESSAGE,
    };
  }
}

function normalizeVoiceFeatures(
  features: VoiceCheckFeatures | undefined,
): VoiceCheckFeatures | null {
  if (!features || typeof features !== "object") return null;
  const normalized: VoiceCheckFeatures = {
    durationMs: roundFinite(features.durationMs, 0),
    sampleRate: roundFinite(features.sampleRate, 0),
    voicedRatio: roundFinite(features.voicedRatio, 3),
    meanPitchHz: roundFinite(features.meanPitchHz, 1),
    pitchStdHz: roundFinite(features.pitchStdHz, 1),
    spectralCentroidHz: roundFinite(features.spectralCentroidHz, 1),
    spectralRolloffHz: roundFinite(features.spectralRolloffHz, 1),
    rmsDb: roundFinite(features.rmsDb, 1),
    zeroCrossingRate: roundFinite(features.zeroCrossingRate, 4),
  };
  const values = Object.values(normalized);
  if (!values.every((value) => Number.isFinite(value))) return null;
  return normalized;
}

function scoreVoiceSimilarity(features: VoiceCheckFeatures | null): {
  passed: boolean;
  score: number;
  reason: VoiceCheckResponse["reason"];
} {
  if (!features) return { passed: false, score: 0, reason: "invalid" };
  if (features.durationMs < 900) {
    return { passed: false, score: 0.05, reason: "too-short" };
  }
  if (
    features.voicedRatio < 0.35 ||
    features.meanPitchHz < 60 ||
    features.meanPitchHz > 260
  ) {
    return { passed: false, score: 0.12, reason: "not-voice" };
  }

  const pitch = triangularScore(features.meanPitchHz, 125, 85);
  const pitchVariation = bandScore(features.pitchStdHz, 6, 70, 24);
  const centroid = triangularScore(features.spectralCentroidHz, 1_550, 1_250);
  const rolloff = triangularScore(features.spectralRolloffHz, 3_500, 2_350);
  const voiced = clamp01((features.voicedRatio - 0.35) / 0.45);
  const loudness = bandScore(features.rmsDb, -48, -8, -24);
  const zcr = bandScore(features.zeroCrossingRate, 0.01, 0.16, 0.055);
  const score =
    pitch * 0.32 +
    centroid * 0.18 +
    rolloff * 0.15 +
    voiced * 0.12 +
    pitchVariation * 0.1 +
    zcr * 0.08 +
    loudness * 0.05;
  const rounded = Math.round(score * 1_000) / 1_000;
  return {
    passed: rounded >= VOICE_VERIFY_THRESHOLD,
    score: rounded,
    reason: rounded >= VOICE_VERIFY_THRESHOLD ? "passed" : "low-score",
  };
}

function triangularScore(value: number, target: number, tolerance: number): number {
  return clamp01(1 - Math.abs(value - target) / tolerance);
}

function bandScore(value: number, min: number, max: number, target: number): number {
  if (value < min || value > max) return 0;
  return triangularScore(value, target, Math.max(target - min, max - target));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function roundFinite(value: number, digits: number): number {
  if (!Number.isFinite(value)) return Number.NaN;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}
