import type { AppConfig } from "../config.js";

import { readNumber, readOptional, readString } from "./_env.js";

export type LlmConfig = AppConfig["llm"];

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function readFloatOrDefault(name: string, fallback: number): number {
  const raw = readOptional(name);
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function loadLlm(): LlmConfig {
  // Provider selection mirrors Aiza: explicit WAZ_TTS_PROVIDER wins;
  // otherwise auto-detect — prefer ElevenLabs when its key is set
  // (the operator opted in by configuring it), fall back to OpenAI.
  const ttsProviderRaw = (readOptional("WAZ_TTS_PROVIDER") ?? "").trim().toLowerCase();
  const elevenLabsKey = readOptional("ELEVENLABS_API_KEY");
  let ttsProvider: AppConfig["llm"]["ttsProvider"];
  if (ttsProviderRaw === "elevenlabs") {
    ttsProvider = "elevenlabs";
  } else if (ttsProviderRaw === "openai") {
    ttsProvider = "openai";
  } else {
    ttsProvider = elevenLabsKey ? "elevenlabs" : "openai";
  }
  return {
    openaiConfigured: Boolean(readOptional("OPENAI_API_KEY")),
    openaiApiKey: readOptional("OPENAI_API_KEY"),
    openaiModel: readString("OPENAI_MODEL", "gpt-4o-mini"),
    openaiMaxOutputTokens: readNumber("OPENAI_MAX_OUTPUT_TOKENS", 512),
    openaiTimeoutMs: readNumber("OPENAI_TIMEOUT_MS", 30_000),
    openaiTtsModel: readString("OPENAI_TTS_MODEL", "gpt-4o-mini-tts"),
    // Default to "ballad" — warmer, storyteller-style masculine read
    // that reads laid-back rather than "clear assistant" (the
    // perception that came with "ash"). Override via OPENAI_TTS_VOICE
    // if a future preset wants "verse" / "echo" / etc.
    openaiTtsVoice: readString("OPENAI_TTS_VOICE", "ballad"),
    openaiTtsFormat: (() => {
      const raw = readString("OPENAI_TTS_FORMAT", "mp3").trim().toLowerCase();
      const allowed = ["mp3", "wav", "opus", "aac", "flac", "pcm"] as const;
      return (allowed as readonly string[]).includes(raw)
        ? (raw as (typeof allowed)[number])
        : "mp3";
    })(),
    openaiTtsTimeoutMs: readNumber("OPENAI_TTS_TIMEOUT_MS", 30_000),
    openaiTtsMaxInputChars: readNumber("OPENAI_TTS_MAX_INPUT_CHARS", 1_000),
    ttsProvider,
    elevenLabsApiKey: readOptional("ELEVENLABS_API_KEY"),
    elevenLabsModel: readString("ELEVENLABS_TTS_MODEL", "eleven_multilingual_v2"),
    // "Brian" — public-catalog smooth/casual male, closest match to
    // Waz's laid-back young-adult NA register.
    elevenLabsVoiceId: readString("ELEVENLABS_VOICE_ID", "nPczCjzI2devNBz1zQrb"),
    elevenLabsTimeoutMs: readNumber("ELEVENLABS_TIMEOUT_MS", 30_000),
    elevenLabsStability: clamp01(
      readFloatOrDefault("ELEVENLABS_STABILITY", 0.4),
    ),
    elevenLabsSimilarityBoost: clamp01(
      readFloatOrDefault("ELEVENLABS_SIMILARITY_BOOST", 0.75),
    ),
    elevenLabsStyle: clamp01(readFloatOrDefault("ELEVENLABS_STYLE", 0.6)),
    elevenLabsSpeakerBoost:
      (readOptional("ELEVENLABS_SPEAKER_BOOST") ?? "true").toLowerCase() !== "false",
  };
}

export function redactLlm(c: LlmConfig): Record<string, unknown> {
  return {
    openaiConfigured: c.openaiConfigured,
    openaiModel: c.openaiModel,
    openaiMaxOutputTokens: c.openaiMaxOutputTokens,
    openaiTimeoutMs: c.openaiTimeoutMs,
    openaiTtsModel: c.openaiTtsModel,
    openaiTtsVoice: c.openaiTtsVoice,
    openaiTtsFormat: c.openaiTtsFormat,
    openaiTtsTimeoutMs: c.openaiTtsTimeoutMs,
    openaiTtsMaxInputChars: c.openaiTtsMaxInputChars,
  };
}
