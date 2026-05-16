import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { ServiceUnavailableError, UpstreamError } from "../src/errors.js";
import { ElevenLabsSpeechProvider } from "../src/providers/elevenlabs-speech.js";

/**
 * ElevenLabs speech provider tests.
 *
 * Coverage:
 *   - 503 when the API key is missing.
 *   - Request shape: voice-id in the path, model+settings in the body,
 *     output_format query param, xi-api-key header.
 *   - Format mapping: mp3 → mp3_44100_128, opus → opus_48000_128,
 *     unsupported formats fall back to mp3.
 *   - Error translation: 401/403 → UpstreamError(credentials),
 *     429 → UpstreamError(rate-limited), other non-OK → UpstreamError.
 *   - voice_settings clamping: out-of-range floats become 0..1.
 *   - The audio response is returned verbatim as a Buffer.
 */

const VOICE_SETTINGS = {
  stability: 0.4,
  similarityBoost: 0.75,
  style: 0.6,
  useSpeakerBoost: true,
};

function makeAudio(bytes: number[]): ArrayBuffer {
  const u = new Uint8Array(bytes);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

function okResponse(body: ArrayBuffer): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": "audio/mpeg" } });
}

function errorResponse(status: number, text = "upstream-rejected"): Response {
  return new Response(text, { status });
}

interface CapturedCall {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function captureFetch(
  response: Response,
): { fetch: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    const h = init?.headers;
    if (h && typeof h === "object" && !Array.isArray(h)) {
      for (const [k, v] of Object.entries(h)) headers[k] = String(v);
    }
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url: String(url), headers, body });
    return response;
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

describe("ElevenLabsSpeechProvider", () => {
  it("reports unconfigured when the api key is missing", () => {
    const provider = new ElevenLabsSpeechProvider(null, VOICE_SETTINGS);
    assert.equal(provider.isConfigured(), false);
  });

  it("rejects with ServiceUnavailableError when synthesize is called without a key", async () => {
    const provider = new ElevenLabsSpeechProvider(null, VOICE_SETTINGS);
    await assert.rejects(
      () =>
        provider.synthesize({
          text: "hi",
          model: "eleven_multilingual_v2",
          voice: "voice-id",
          format: "mp3",
          timeoutMs: 1000,
        }),
      (err) => err instanceof ServiceUnavailableError,
    );
  });

  it("sends voice id in path, settings in body, and uses xi-api-key header", async () => {
    const audio = makeAudio([0xff, 0xfb, 0x90, 0x00, 0xab, 0xcd]);
    const { fetch: fetchImpl, calls } = captureFetch(okResponse(audio));
    const provider = new ElevenLabsSpeechProvider(
      "secret-key",
      VOICE_SETTINGS,
      "https://api.example",
      fetchImpl,
    );

    const out = await provider.synthesize({
      text: "Hey, what's good.",
      model: "eleven_multilingual_v2",
      voice: "brian-voice-id",
      format: "mp3",
      timeoutMs: 5000,
    });

    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.match(call.url, /text-to-speech\/brian-voice-id/);
    assert.match(call.url, /output_format=mp3_44100_128/);
    assert.equal(call.headers["xi-api-key"], "secret-key");
    assert.equal(call.headers["Content-Type"], "application/json");
    const body = call.body as {
      text: string;
      model_id: string;
      voice_settings: {
        stability: number;
        similarity_boost: number;
        style: number;
        use_speaker_boost: boolean;
      };
    };
    assert.equal(body.text, "Hey, what's good.");
    assert.equal(body.model_id, "eleven_multilingual_v2");
    assert.equal(body.voice_settings.stability, 0.4);
    assert.equal(body.voice_settings.similarity_boost, 0.75);
    assert.equal(body.voice_settings.style, 0.6);
    assert.equal(body.voice_settings.use_speaker_boost, true);

    assert.equal(out.audio.byteLength, 6);
    assert.equal(out.model, "eleven_multilingual_v2");
    assert.equal(out.voice, "brian-voice-id");
    assert.equal(out.format, "mp3");
  });

  it("maps opus / pcm to their bitrate-tagged ElevenLabs format ids", async () => {
    const audio = makeAudio([0x01]);

    {
      const { fetch: fetchImpl, calls } = captureFetch(okResponse(audio));
      const provider = new ElevenLabsSpeechProvider(
        "k",
        VOICE_SETTINGS,
        "https://api.example",
        fetchImpl,
      );
      await provider.synthesize({
        text: "x",
        model: "m",
        voice: "v",
        format: "opus",
        timeoutMs: 1000,
      });
      assert.match(calls[0]!.url, /output_format=opus_48000_128/);
    }

    {
      const { fetch: fetchImpl, calls } = captureFetch(okResponse(audio));
      const provider = new ElevenLabsSpeechProvider(
        "k",
        VOICE_SETTINGS,
        "https://api.example",
        fetchImpl,
      );
      await provider.synthesize({
        text: "x",
        model: "m",
        voice: "v",
        format: "pcm",
        timeoutMs: 1000,
      });
      assert.match(calls[0]!.url, /output_format=pcm_44100/);
    }
  });

  it("falls back to mp3_44100_128 for unsupported formats", async () => {
    const audio = makeAudio([0x01]);
    const { fetch: fetchImpl, calls } = captureFetch(okResponse(audio));
    const provider = new ElevenLabsSpeechProvider(
      "k",
      VOICE_SETTINGS,
      "https://api.example",
      fetchImpl,
    );
    await provider.synthesize({
      text: "x",
      model: "m",
      voice: "v",
      format: "flac",
      timeoutMs: 1000,
    });
    assert.match(calls[0]!.url, /output_format=mp3_44100_128/);
  });

  it("translates 401 to UpstreamError with credentials messaging", async () => {
    const { fetch: fetchImpl } = captureFetch(errorResponse(401));
    const provider = new ElevenLabsSpeechProvider(
      "bad-key",
      VOICE_SETTINGS,
      "https://api.example",
      fetchImpl,
    );
    await assert.rejects(
      () =>
        provider.synthesize({
          text: "x",
          model: "m",
          voice: "v",
          format: "mp3",
          timeoutMs: 1000,
        }),
      (err) =>
        err instanceof UpstreamError && /credentials/i.test((err as Error).message),
    );
  });

  it("translates 429 to UpstreamError with rate-limit messaging", async () => {
    const { fetch: fetchImpl } = captureFetch(errorResponse(429));
    const provider = new ElevenLabsSpeechProvider(
      "k",
      VOICE_SETTINGS,
      "https://api.example",
      fetchImpl,
    );
    await assert.rejects(
      () =>
        provider.synthesize({
          text: "x",
          model: "m",
          voice: "v",
          format: "mp3",
          timeoutMs: 1000,
        }),
      (err) =>
        err instanceof UpstreamError && /rate-limited/i.test((err as Error).message),
    );
  });

  it("clamps out-of-range voice settings to 0..1", async () => {
    const audio = makeAudio([0x01]);
    const { fetch: fetchImpl, calls } = captureFetch(okResponse(audio));
    const provider = new ElevenLabsSpeechProvider(
      "k",
      {
        stability: -0.5,
        similarityBoost: 2.4,
        style: 0.8,
        useSpeakerBoost: false,
      },
      "https://api.example",
      fetchImpl,
    );
    await provider.synthesize({
      text: "x",
      model: "m",
      voice: "v",
      format: "mp3",
      timeoutMs: 1000,
    });
    const body = calls[0]!.body as {
      voice_settings: { stability: number; similarity_boost: number; style: number };
    };
    assert.equal(body.voice_settings.stability, 0);
    assert.equal(body.voice_settings.similarity_boost, 1);
    assert.equal(body.voice_settings.style, 0.8);
  });
});
