import type { VoiceCheckFeatures, VoiceCheckResponse } from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, ValidationError } from "../errors.js";
import type { SpeechProvider } from "../providers/openai-speech.js";

import type { AuditLog } from "./audit.js";
import { auditAction, authorize } from "./permissions.js";

const SPEAK_ACTION_CLASS = "waz.voice.speak";
const VERIFY_ACTION_CLASS = "waz.voice.verify";

/**
 * Canonical first-attempt refusal. Wasif's voice gate is the entry
 * door to Waz; the first time a non-Wasif voice tries to step
 * through, we say the same thing every time. Tests pin this string.
 */
export const VOICE_DENIAL_MESSAGE = "Sorry, I only talk to Wasif";

/**
 * Escalating refusal copy for consecutive failed verify attempts.
 * Index 0 is the canonical first-attempt line; index N is the line
 * used on the (N+1)th consecutive failure. After we run out of
 * entries we keep cycling through the tail-end "dry / dismissive"
 * pool so a determined impersonator keeps hearing fresh snark
 * instead of the same line forever.
 *
 * Funny, not abusive. No slurs, no protected-attribute teasing, no
 * threats — see the persona guardrails in `services/persona.ts`.
 */
const VOICE_DENIAL_ESCALATION: readonly string[] = [
  VOICE_DENIAL_MESSAGE,
  "Nice try. Still not Wasif.",
  "You think I'm dumb? I'm literally the AI version of Wasif. Try harder.",
  "Bold move pretending to be Wasif with absolutely none of the Wasif energy.",
  "This is getting embarrassing. For you, not me.",
  "I've seen bronze-league StarCraft cheese with more convincing execution than this.",
  "Still not Wasif. At this point I'm just collecting evidence for the comedy.",
  "You're really trying to outsmart an AI engineer's AI clone. That's adorable.",
  "Okay, now I'm invested. Not convinced. Just entertained.",
  "Access denied again. I only talk to Wasif, and whatever this is, respectfully, is not the guy.",
];

/**
 * Cycled after the scripted escalation runs out. Dry, dismissive,
 * still not threatening.
 */
const VOICE_DENIAL_TAIL: readonly string[] = [
  "This impersonation attempt has gone from suspicious to performance art.",
  "I respect the commitment. I do not respect the execution.",
  "You have failed the Wasif check again. Historic consistency, honestly.",
  "Still no. But please continue, I'm learning what not to do.",
];

/**
 * Pick the refusal line for the Nth consecutive failure (1-indexed:
 * the first failed attempt is `attemptCount = 1`).
 */
export function escalateVoiceDenialMessage(attemptCount: number): string {
  const n = Math.max(1, Math.floor(attemptCount));
  if (n <= VOICE_DENIAL_ESCALATION.length) {
    return VOICE_DENIAL_ESCALATION[n - 1]!;
  }
  const tailIndex = (n - VOICE_DENIAL_ESCALATION.length - 1) % VOICE_DENIAL_TAIL.length;
  return VOICE_DENIAL_TAIL[tailIndex]!;
}

/**
 * Welcome-back line shown the first time Wasif successfully passes
 * the gate after one or more failed unauthorized attempts. Severity
 * scales with how many strangers Waz had to fend off in the meantime.
 * Returns `null` when there were no failed attempts — the normal
 * Wasif-returns flow has no prepend at all.
 */
export function welcomeBackAfterFailures(failedAttempts: number): string | null {
  const n = Math.max(0, Math.floor(failedAttempts));
  if (n <= 0) return null;
  if (n <= 2) {
    return "Thank god you're back. Someone tried to pretend they were you earlier. Anyway —";
  }
  if (n <= 5) {
    return "Bro, finally. We had someone doing a very mid Wasif impression in here. Anyway —";
  }
  if (n <= 9) {
    return "You're back. Good. Someone was repeatedly trying to impersonate you, and honestly it was painful to watch. Anyway —";
  }
  return "Finally, the real Wasif. We had a full identity-theft comedy special happening in here. I handled it, obviously. Anyway —";
}
/**
 * Verify gate threshold. Intentionally generous (ADR-0032 §Consequences
 * acknowledges false-rejects are possible — Wasif's product call is
 * to bias toward false-accepts so a tired / deeper / quieter
 * delivery still gets through). Lowered from 0.45 → 0.30 to make the
 * gate significantly more permissive; the spectral and voicing
 * pre-gates still catch clearly non-Wasif samples before scoring.
 * Don't ratchet this up without Wasif's explicit say-so.
 */
const VOICE_VERIFY_THRESHOLD = 0.30;
const WASIF_SPOKEN_FORM = "Wa-sif";
const WASIF_NAME_RE = /\bWasif\b/gi;
const WASIF_PRONUNCIATION_INSTRUCTION =
  'Pronounce "Wasif" as "Wa-sif": open with a soft "Wa/Was" sound, ' +
  'not a hard "Waz"; keep the second syllable short as "sif", with ' +
  'only a slight natural "zif" quality if it happens. Let it flow as ' +
  '"Wa-sif", not "Waz-if", "Was-eef", or "Wah-seef".';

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
  wakeSessionId?: string;
}

export function applyVoicePronunciationHints(text: string): string {
  return text.replace(WASIF_NAME_RE, (match, offset: number, full: string) => {
    if (tokenAround(full, offset, offset + match.length).includes("@")) {
      return match;
    }
    return WASIF_SPOKEN_FORM;
  });
}

function tokenAround(text: string, start: number, end: number): string {
  let tokenStart = start;
  while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1]!)) tokenStart--;
  let tokenEnd = end;
  while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) tokenEnd++;
  return text.slice(tokenStart, tokenEnd);
}

function withVoicePronunciationInstructions(instructions: string | undefined): string {
  const trimmed = instructions?.trim();
  if (!trimmed) return WASIF_PRONUNCIATION_INSTRUCTION;
  if (/wa-sif/i.test(trimmed) && /waz-if/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}\n\n${WASIF_PRONUNCIATION_INSTRUCTION}`;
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
  /**
   * Running count of consecutive failed (unauthorized) verifies
   * since the last successful Wasif verification. Resets to zero
   * the next time the gate passes; that pass is also when the
   * "someone tried to impersonate you" prepend is emitted. Held in
   * process memory only — see ADR-0032 / the unauthorized-attempt
   * note in the chat-router memory doc. A process restart drops
   * the count, which is acceptable: an impersonator who waits out
   * a redeploy still hits the canonical first-attempt line.
   */
  private failedVerifies = 0;
  private wakeSessionId: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly provider: SpeechProvider,
    private readonly audit: AuditLog,
  ) {}

  /** Test-only: read the live failed-verify counter. */
  __failedVerifyCountForTests(): number {
    return this.failedVerifies;
  }

  /** Test-only: force-reset the failed-verify counter. */
  __resetFailedVerifyCountForTests(): void {
    this.failedVerifies = 0;
    this.wakeSessionId = null;
  }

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
    const speechText = applyVoicePronunciationHints(input.text);
    const instructions = withVoicePronunciationInstructions(input.instructions);
    const start = Date.now();

    try {
      const result = await this.provider.synthesize({
        text: speechText,
        model,
        voice,
        format,
        instructions,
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
          instructionsChars: instructions.length,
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
    const wakeSessionId = normalizeWakeSessionId(input.wakeSessionId);
    if (wakeSessionId && wakeSessionId !== this.wakeSessionId) {
      this.wakeSessionId = wakeSessionId;
      this.failedVerifies = 0;
    }
    const features = normalizeVoiceFeatures(input.features);
    const verdict = scoreVoiceSimilarity(features);

    // Snapshot the failed-attempt count BEFORE we update it. The
    // response reports the pre-call value (the count of failures
    // that came before the one happening right now) — that is what
    // the frontend uses to choose the escalation level.
    const priorFailures = this.failedVerifies;
    let escalatedMessage: string | undefined;
    let welcomeBack: string | undefined;
    if (verdict.passed) {
      // Successful Wasif verify. If there were prior failed attempts
      // since the last Wasif session, emit a one-shot welcome-back
      // line and reset the counter. The frontend prepends it to
      // Waz's next reply.
      const back = welcomeBackAfterFailures(priorFailures);
      if (back) welcomeBack = back;
      this.failedVerifies = 0;
    } else {
      // Failed attempt. Bump the counter and pick the escalation
      // line tied to that attempt number.
      this.failedVerifies = priorFailures + 1;
      escalatedMessage = escalateVoiceDenialMessage(this.failedVerifies);
    }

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
        priorFailedAttempts: priorFailures,
        consecutiveFailedAttempts: this.failedVerifies,
        welcomedBack: Boolean(welcomeBack),
        wakeSessionPresent: Boolean(wakeSessionId),
      },
    });

    return {
      passed: verdict.passed,
      score: verdict.score,
      threshold: VOICE_VERIFY_THRESHOLD,
      reason: verdict.reason,
      auditId: entry.id,
      message: verdict.passed ? undefined : escalatedMessage,
      failedAttempts: verdict.passed ? priorFailures : this.failedVerifies,
      welcomeBack,
    };
  }
}

function normalizeWakeSessionId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 128);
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
  // Tuning posture (ADR-0032 §Consequences). Bias hard toward
  // false-accept: Wasif's pitch shifts noticeably when tired,
  // quiet, or processing a non-ideal microphone, and a false-reject
  // locks him out of his own software. The pre-gates below still
  // reject clearly non-masculine pitches, anything that isn't
  // really speech, and clearly off-spectrum impostor samples. Within
  // those windows, scoring is intentionally very permissive.
  if (!features) return { passed: false, score: 0, reason: "invalid" };
  if (features.durationMs < 600) {
    return { passed: false, score: 0.05, reason: "too-short" };
  }
  if (
    features.voicedRatio < 0.12 ||
    features.meanPitchHz < 50 ||
    features.meanPitchHz > 240
  ) {
    return { passed: false, score: 0.12, reason: "not-voice" };
  }
  // Spectral pre-gate. The masculine-pitch band lets a few clearly-
  // off-band impostors through (e.g. a high-pitched throat singer
  // hitting 220 Hz). Their spectral centroid and rolloff sit far
  // outside Wasif's voice — reject before scoring so realistic
  // Wasif samples get the full benefit of a low threshold.
  if (
    features.spectralCentroidHz > 2_500 ||
    features.spectralRolloffHz > 5_500
  ) {
    return { passed: false, score: 0.18, reason: "low-score" };
  }

  // Triangular / band tolerances widened — tired-Wasif, whisper-
  // Wasif, and over-the-laptop-mic Wasif all need to fit.
  const pitch = triangularScore(features.meanPitchHz, 110, 130);
  const pitchVariation = bandScore(features.pitchStdHz, 2, 100, 22);
  const centroid = triangularScore(features.spectralCentroidHz, 1_500, 1_800);
  const rolloff = triangularScore(features.spectralRolloffHz, 3_500, 3_200);
  const voiced = clamp01((features.voicedRatio - 0.10) / 0.65);
  const loudness = bandScore(features.rmsDb, -65, -2, -22);
  const zcr = bandScore(features.zeroCrossingRate, 0.003, 0.28, 0.06);
  // Weights stay roughly balanced; the spectral pre-gate above
  // means we no longer need centroid/rolloff to dominate scoring
  // to reject obvious impostors.
  const score =
    pitch * 0.16 +
    centroid * 0.16 +
    rolloff * 0.14 +
    voiced * 0.20 +
    pitchVariation * 0.10 +
    zcr * 0.12 +
    loudness * 0.12;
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
