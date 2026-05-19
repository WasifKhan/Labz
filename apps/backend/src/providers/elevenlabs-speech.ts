import { ServiceUnavailableError, UpstreamError } from "../errors.js";

import type {
  SpeechProvider,
  SpeechSynthesisInput,
  SpeechSynthesisOutput,
} from "./openai-speech.js";

/**
 * ElevenLabs speech (TTS) provider — server-side only.
 *
 * Authorized scope (ADR-0020): same as `OpenAiSpeechProvider` — the
 * Labz voice agent at POST /api/voice/speak. This is the default
 * provider when `ELEVENLABS_API_KEY` is set; the OpenAI provider is
 * used only when ElevenLabs has no key or when
 * `LABZ_TTS_PROVIDER=openai` forces it. No other code path may
 * instantiate this provider.
 *
 * Why this exists: OpenAI's `gpt-4o-mini-tts` reads text in a "TTS"
 * register no matter how warm we make the `instructions`. ElevenLabs
 * v2/v3 produces audibly more human prosody — pauses, breaths, casual
 * cadence — which is what the Labz voice profile is supposed to convey.
 *
 * Hard rules:
 *   - The API key is read only inside this module and never logged.
 *   - The voice ID is a public-catalog id; no cloned-voice flows here.
 *   - Errors are translated to typed UpstreamError /
 *     ServiceUnavailableError; raw upstream messages are kept short
 *     and never include the input text.
 *   - The OpenAI-only `instructions` field is silently ignored — the
 *     ElevenLabs API doesn't accept free-form style text. Tone is
 *     shaped via voice-id + voice_settings instead.
 */

export interface ElevenLabsVoiceSettings {
  /** 0..1. Lower = more expressive / variable; higher = more monotone. */
  stability: number;
  /** 0..1. How tightly to match the source voice character. */
  similarityBoost: number;
  /** 0..1. Style exaggeration; higher = more emotive (v2/v3). */
  style: number;
  /** Boost speaker-similarity at the cost of a small quality hit. */
  useSpeakerBoost: boolean;
}

const _DEFAULT_API_BASE = "https://api.elevenlabs.io";

export class ElevenLabsSpeechProvider implements SpeechProvider {
  public readonly id = "elevenlabs-tts";

  constructor(
    private readonly apiKey: string | null,
    private readonly voiceSettings: ElevenLabsVoiceSettings,
    private readonly apiBase: string = _DEFAULT_API_BASE,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async synthesize(input: SpeechSynthesisInput): Promise<SpeechSynthesisOutput> {
    if (!this.apiKey) {
      throw new ServiceUnavailableError(
        "ELEVENLABS_API_KEY is not set; /api/voice/speak is disabled.",
        { provider: this.id },
      );
    }

    const outputFormat = mapOutputFormat(input.format);
    const url =
      `${this.apiBase}/v1/text-to-speech/${encodeURIComponent(input.voice)}` +
      `?output_format=${encodeURIComponent(outputFormat)}`;

    const body = {
      text: input.text,
      model_id: input.model,
      voice_settings: {
        stability: clamp01(this.voiceSettings.stability),
        similarity_boost: clamp01(this.voiceSettings.similarityBoost),
        style: clamp01(this.voiceSettings.style),
        use_speaker_boost: this.voiceSettings.useSpeakerBoost,
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "xi-api-key": this.apiKey,
          "Content-Type": "application/json",
          Accept: acceptHeaderFor(input.format),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err: unknown) {
      const isAbort =
        typeof err === "object" &&
        err !== null &&
        "name" in err &&
        (err as { name: string }).name === "AbortError";
      throw new UpstreamError(
        isAbort ? "ElevenLabs TTS request timed out." : "ElevenLabs TTS request failed.",
        {
          provider: this.id,
          upstreamStatus: null,
          summary: err instanceof Error ? err.message.slice(0, 200) : "fetch error",
        },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      // Read and discard the body so the socket can close cleanly,
      // but never propagate upstream text — it can echo the prompt.
      try {
        await res.arrayBuffer();
      } catch {
        /* swallow — we already have the status */
      }
      if (res.status === 401 || res.status === 403) {
        throw new UpstreamError("ElevenLabs rejected the credentials.", {
          provider: this.id,
          upstreamStatus: res.status,
        });
      }
      if (res.status === 429) {
        throw new UpstreamError("ElevenLabs rate-limited the request.", {
          provider: this.id,
          upstreamStatus: res.status,
        });
      }
      throw new UpstreamError("ElevenLabs TTS request failed.", {
        provider: this.id,
        upstreamStatus: res.status,
      });
    }

    const ab = await res.arrayBuffer();
    return {
      audio: Buffer.from(ab),
      model: input.model,
      voice: input.voice,
      format: input.format,
    };
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function mapOutputFormat(format: SpeechSynthesisInput["format"]): string {
  // ElevenLabs uses bitrate-tagged ids; we pick reasonable defaults
  // for each generic format Labz exposes. Unsupported formats fall back
  // to mp3 — the Labz default and the format every browser plays.
  switch (format) {
    case "mp3":
      return "mp3_44100_128";
    case "pcm":
      return "pcm_44100";
    case "opus":
      return "opus_48000_128";
    case "wav":
    case "aac":
    case "flac":
    default:
      return "mp3_44100_128";
  }
}

function acceptHeaderFor(format: SpeechSynthesisInput["format"]): string {
  switch (format) {
    case "pcm":
      return "audio/L16";
    case "opus":
      return "audio/ogg";
    case "mp3":
    case "wav":
    case "aac":
    case "flac":
    default:
      return "audio/mpeg";
  }
}
