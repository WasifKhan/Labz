import type { AppConfig } from "../config.js";
import { ElevenLabsSpeechProvider } from "../providers/elevenlabs-speech.js";
import { OpenAiEmbeddingProvider } from "../providers/openai-embeddings.js";
import {
  OpenAiSpeechProvider,
  type SpeechProvider,
} from "../providers/openai-speech.js";
import { OpenAiProvider } from "../providers/openai.js";

export interface BuiltProviders {
  llm: OpenAiProvider;
  speech: SpeechProvider;
  embedding: OpenAiEmbeddingProvider;
}

export function buildProviders(config: AppConfig): BuiltProviders {
  const llm = new OpenAiProvider(config.llm.openaiApiKey);
  // ADR-0020: third authorized OpenAI consumer — the voice agent's
  // TTS surface. Distinct provider class so the LlmProvider seam
  // remains chat-only, and so future SpeechProvider swaps are local
  // to this slot. Provider is auto-detected from credentials
  // (ElevenLabs preferred when its key is set); set
  // `LABZ_TTS_PROVIDER=openai` to force the OpenAI path.
  const speech: SpeechProvider =
    config.llm.ttsProvider === "elevenlabs"
      ? new ElevenLabsSpeechProvider(config.llm.elevenLabsApiKey, {
          stability: config.llm.elevenLabsStability,
          similarityBoost: config.llm.elevenLabsSimilarityBoost,
          style: config.llm.elevenLabsStyle,
          useSpeakerBoost: config.llm.elevenLabsSpeakerBoost,
        })
      : new OpenAiSpeechProvider(config.llm.openaiApiKey);
  // ADR-0023 — fourth authorised OpenAI consumer (semantic memory
  // retrieval). The provider is only consumed by MemoryStoreService
  // and EmbeddingBackfillService; no route embeds user input directly.
  const embedding = new OpenAiEmbeddingProvider(config.llm.openaiApiKey);
  return { llm, speech, embedding };
}
