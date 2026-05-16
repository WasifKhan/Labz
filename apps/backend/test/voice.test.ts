import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import type { AppConfig } from "../src/config.js";
import { ServiceUnavailableError, ValidationError } from "../src/errors.js";
import type {
  SpeechProvider,
  SpeechSynthesisInput,
  SpeechSynthesisOutput,
} from "../src/providers/openai-speech.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { OpenAiVoiceService } from "../src/services/voice.js";

/**
 * Voice service tests (ADR-0020).
 *
 * The OpenAI TTS provider is mocked — tests never call the real
 * upstream. We assert:
 *   - 503 when the provider is unconfigured (key missing).
 *   - ValidationError on empty / oversize text.
 *   - Happy-path returns the provider's audio bytes, the correct
 *     model / voice / format, and a non-zero latency.
 *   - Every call appends an audit entry (success and failure paths).
 *   - The audit detail records metadata only — no text and no audio.
 *   - The frontend stylePrompt flows through to the provider as
 *     `instructions`.
 */

function baseConfig(): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      openaiConfigured: true,
      openaiApiKey: "test-key",
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
      openaiTtsModel: "gpt-4o-mini-tts",
      openaiTtsVoice: "ash",
      openaiTtsFormat: "mp3",
      openaiTtsTimeoutMs: 5_000,
      openaiTtsMaxInputChars: 240,
    },
  } as unknown as AppConfig;
}

class RecordingSpeechProvider implements SpeechProvider {
  public readonly id = "openai-tts-mock";
  configured = true;
  lastInput: SpeechSynthesisInput | null = null;
  audio: Buffer = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4c, 0x41, 0x4d, 0x45]); // 8 bytes
  failNext: Error | null = null;

  isConfigured(): boolean {
    return this.configured;
  }
  async synthesize(input: SpeechSynthesisInput): Promise<SpeechSynthesisOutput> {
    this.lastInput = input;
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
    return {
      audio: this.audio,
      model: input.model,
      voice: input.voice,
      format: input.format,
    };
  }
}

describe("OpenAiVoiceService", () => {
  let provider: RecordingSpeechProvider;
  let audit: InMemoryAuditLog;
  let service: OpenAiVoiceService;

  beforeEach(() => {
    provider = new RecordingSpeechProvider();
    audit = new InMemoryAuditLog(64);
    service = new OpenAiVoiceService(baseConfig(), provider, audit);
  });

  it("returns 503 when the provider is unconfigured", async () => {
    provider.configured = false;
    await assert.rejects(
      () => service.speak({ text: "hello" }),
      (err) => err instanceof ServiceUnavailableError,
    );
  });

  it("rejects empty input with a ValidationError", async () => {
    await assert.rejects(
      () => service.speak({ text: "   " }),
      (err) => err instanceof ValidationError,
    );
  });

  it("rejects oversize input with a ValidationError", async () => {
    const huge = "x".repeat(241);
    await assert.rejects(
      () => service.speak({ text: huge }),
      (err) =>
        err instanceof ValidationError &&
        /exceeds 240 characters/.test((err as Error).message),
    );
  });

  it("forwards the configured model / voice / format / instructions to the provider", async () => {
    const result = await service.speak({
      text: "Hey Wasif, you're back.",
      instructions: "Speak in a chill, laid-back young-adult tone.",
      profileId: "waz.wasif-aligned-default.v3",
    });
    assert.equal(provider.lastInput?.model, "gpt-4o-mini-tts");
    assert.equal(provider.lastInput?.voice, "ash");
    assert.equal(provider.lastInput?.format, "mp3");
    assert.match(provider.lastInput?.instructions ?? "", /chill|laid-back|young/i);
    assert.equal(result.audio.byteLength, provider.audio.byteLength);
    assert.equal(result.format, "mp3");
  });

  it("honors per-call voice / model / format overrides", async () => {
    await service.speak({
      text: "hi",
      voice: "onyx",
      model: "tts-1",
      format: "wav",
    });
    assert.equal(provider.lastInput?.voice, "onyx");
    assert.equal(provider.lastInput?.model, "tts-1");
    assert.equal(provider.lastInput?.format, "wav");
  });

  it("appends a success audit entry with metadata only — never the text or audio", async () => {
    await service.speak({
      text: "Yo Wasif, good to see you back.",
      instructions: "chill",
      profileId: "waz.wasif-aligned-default.v3",
    });
    const entries = audit.list({ limit: 16 }).entries;
    const last = entries[entries.length - 1];
    assert.ok(last, "audit entry written");
    assert.equal(last.actor, "backend.services.voice");
    assert.equal(last.actionClass, "waz.voice.speak");
    assert.equal(last.outcome, "success");
    const detail = last.detail as Record<string, unknown>;
    assert.equal(detail.format, "mp3");
    assert.equal(detail.model, "gpt-4o-mini-tts");
    assert.equal(detail.voice, "ash");
    assert.equal(detail.profileId, "waz.wasif-aligned-default.v3");
    assert.equal(detail.textChars, "Yo Wasif, good to see you back.".length);
    assert.equal(detail.audioBytes, provider.audio.byteLength);
    // Hard rule: text and audio bytes are NEVER stored in audit.
    assert.equal(
      "text" in detail,
      false,
      "audit detail must not include the input text",
    );
    assert.equal(
      "audio" in detail,
      false,
      "audit detail must not include audio bytes",
    );
  });

  it("appends a failure audit entry and re-throws on provider error", async () => {
    provider.failNext = new Error("upstream blew up");
    await assert.rejects(() => service.speak({ text: "hi" }));
    const entries = audit.list({ limit: 16 }).entries;
    const last = entries[entries.length - 1];
    assert.ok(last);
    assert.equal(last.outcome, "failure");
    const detail = last.detail as Record<string, unknown>;
    assert.equal(detail.errorMessage, "upstream blew up");
    assert.equal("text" in detail, false);
  });
});
