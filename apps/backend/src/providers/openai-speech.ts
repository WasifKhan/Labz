import OpenAI from "openai";

import { ServiceUnavailableError, UpstreamError } from "../errors.js";

/**
 * OpenAI speech (TTS) provider — server-side only.
 *
 * Authorized scope (ADR-0020): the Labz voice agent at
 * POST /api/voice/speak. Distinct from `OpenAiProvider`
 * (chat completions, ADR-0003 / ADR-0011). No other code path may
 * instantiate this provider; cross-module imports of the OpenAI SDK
 * are still constrained to this file and `openai.ts`.
 *
 * Hard rules:
 *   - The API key is read only inside this module and never logged.
 *   - The OpenAI client is created lazily so unit tests can run
 *     without a key.
 *   - The `instructions` field carries the VoiceProfile stylePrompt
 *     verbatim. No celebrity-named text leaks through (the frontend
 *     profile copy guarantees this).
 *   - Errors are translated to typed UpstreamError /
 *     ServiceUnavailableError; raw upstream messages are kept short
 *     and never include the input text in the message.
 */

export interface SpeechSynthesisInput {
  text: string;
  model: string;
  voice: string;
  format: "mp3" | "wav" | "opus" | "aac" | "flac" | "pcm";
  instructions?: string;
  timeoutMs: number;
}

export interface SpeechSynthesisOutput {
  audio: Buffer;
  model: string;
  voice: string;
  format: SpeechSynthesisInput["format"];
}

export interface SpeechProvider {
  /** Stable id used in logs / audit. */
  id: string;
  isConfigured(): boolean;
  synthesize(input: SpeechSynthesisInput): Promise<SpeechSynthesisOutput>;
}

export class OpenAiSpeechProvider implements SpeechProvider {
  public readonly id = "openai-tts";
  private client: OpenAI | null = null;

  constructor(private readonly apiKey: string | null) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async synthesize(input: SpeechSynthesisInput): Promise<SpeechSynthesisOutput> {
    if (!this.apiKey) {
      throw new ServiceUnavailableError(
        "OPENAI_API_KEY is not set; /api/voice/speak is disabled.",
        { provider: "openai-tts" },
      );
    }
    if (!this.client) {
      this.client = new OpenAI({ apiKey: this.apiKey, timeout: input.timeoutMs });
    }

    try {
      const params: Record<string, unknown> = {
        model: input.model,
        voice: input.voice,
        input: input.text,
        response_format: input.format,
      };
      // Only models that accept an instructions field receive one.
      // `gpt-4o-mini-tts` does; `tts-1` / `tts-1-hd` ignore unknown
      // params on the SDK side, but we keep the surface minimal.
      if (input.instructions && /4o-mini-tts|4o-tts/i.test(input.model)) {
        params.instructions = input.instructions;
      }
      // The SDK returns a Response-like object; arrayBuffer() gives
      // us the raw audio bytes.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res: any = await this.client.audio.speech.create(params as any);
      const ab: ArrayBuffer = await res.arrayBuffer();
      return {
        audio: Buffer.from(ab),
        model: input.model,
        voice: input.voice,
        format: input.format,
      };
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status: number }).status)
          : 0;
      const summary =
        err instanceof Error ? err.message.slice(0, 200) : "unknown upstream error";
      if (status === 401 || status === 403) {
        throw new UpstreamError("OpenAI rejected the credentials.", {
          provider: "openai-tts",
          upstreamStatus: status,
        });
      }
      if (status === 429) {
        throw new UpstreamError("OpenAI rate-limited the request.", {
          provider: "openai-tts",
          upstreamStatus: status,
        });
      }
      throw new UpstreamError("OpenAI TTS request failed.", {
        provider: "openai-tts",
        upstreamStatus: status || null,
        summary,
      });
    }
  }
}
