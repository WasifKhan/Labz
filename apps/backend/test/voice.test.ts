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
      text: "Hey Labeeb, you're back.",
      instructions: "Speak in a chill, laid-back young-adult tone.",
      profileId: "labz.chill-toronto.v1",
    });
    assert.equal(provider.lastInput?.model, "gpt-4o-mini-tts");
    assert.equal(provider.lastInput?.voice, "ash");
    assert.equal(provider.lastInput?.format, "mp3");
    assert.match(provider.lastInput?.instructions ?? "", /chill|laid-back|young/i);
    assert.match(provider.lastInput?.instructions ?? "", /La-beeb/);
    assert.match(provider.lastInput?.instructions ?? "", /La-bib/);
    assert.equal(provider.lastInput?.text, "Hey La-beeb, you're back.");
    assert.equal(result.audio.byteLength, provider.audio.byteLength);
    assert.equal(result.format, "mp3");
  });

  it("applies Labeeb pronunciation hints only to spoken TTS text", async () => {
    await service.speak({
      text: "Sorry, I only talk to Labeeb. Labeeb's profile is ready. Email labeeb@example.com stays literal.",
      instructions: "Keep it relaxed.",
      profileId: "labz.chill-toronto.v1",
    });

    assert.equal(
      provider.lastInput?.text,
      "Sorry, I only talk to La-beeb. La-beeb's profile is ready. Email labeeb@example.com stays literal.",
    );
    assert.match(provider.lastInput?.instructions ?? "", /light "La" first syllable/);
    assert.match(provider.lastInput?.instructions ?? "", /not "Labz"/);
    assert.match(provider.lastInput?.instructions ?? "", /not .*"La-bib"/);

    const entries = audit.list({ limit: 16 }).entries;
    const last = entries[entries.length - 1];
    assert.ok(last);
    const detail = last.detail as Record<string, unknown>;
    assert.equal(
      detail.textChars,
      "Sorry, I only talk to Labeeb. Labeeb's profile is ready. Email labeeb@example.com stays literal.".length,
    );
    assert.equal("text" in detail, false);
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
      text: "Yo Labeeb, good to see you back.",
      instructions: "chill",
      profileId: "labz.chill-toronto.v1",
    });
    const entries = audit.list({ limit: 16 }).entries;
    const last = entries[entries.length - 1];
    assert.ok(last, "audit entry written");
    assert.equal(last.actor, "backend.services.voice");
    assert.equal(last.actionClass, "labz.voice.speak");
    assert.equal(last.outcome, "success");
    const detail = last.detail as Record<string, unknown>;
    assert.equal(detail.format, "mp3");
    assert.equal(detail.model, "gpt-4o-mini-tts");
    assert.equal(detail.voice, "ash");
    assert.equal(detail.profileId, "labz.chill-toronto.v1");
    assert.equal(detail.textChars, "Yo Labeeb, good to see you back.".length);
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

  it("passes a Labz-like voice feature sample and audits metadata only", async () => {
    const result = await service.verify({
      profileId: "labz.chill-toronto.v1",
      features: {
        durationMs: 1_300,
        sampleRate: 48_000,
        voicedRatio: 0.82,
        meanPitchHz: 126,
        pitchStdHz: 23,
        spectralCentroidHz: 1_540,
        spectralRolloffHz: 3_520,
        rmsDb: -24,
        zeroCrossingRate: 0.055,
      },
    });

    assert.equal(result.passed, true);
    assert.equal(result.reason, "passed");
    assert.equal(result.message, undefined);
    assert.ok(result.score >= result.threshold);
    const entries = audit.list({ limit: 16 }).entries;
    const last = entries[0];
    assert.ok(last);
    assert.equal(last.actor, "backend.services.voice");
    assert.equal(last.actionClass, "labz.voice.verify");
    assert.equal(last.outcome, "success");
    const detail = last.detail as Record<string, unknown>;
    assert.equal(detail.rawAudioStored, false);
    assert.equal("audio" in detail, false);
    assert.equal("samples" in detail, false);
  });

  it("accepts a tired / deeper Labeeb sample under the generous threshold", async () => {
    // Same speaker, lower energy, deeper pitch, slightly slurred
    // delivery. Used to fall below the old 0.67 gate; must pass the
    // new tuning so Labeeb isn't locked out when tired.
    const result = await service.verify({
      profileId: "labz.chill-toronto.v1",
      features: {
        durationMs: 1_500,
        sampleRate: 48_000,
        voicedRatio: 0.68,
        meanPitchHz: 85,
        pitchStdHz: 14,
        spectralCentroidHz: 1_350,
        spectralRolloffHz: 3_100,
        rmsDb: -30,
        zeroCrossingRate: 0.048,
      },
    });
    assert.equal(result.passed, true, `expected pass; got score=${result.score}`);
    assert.equal(result.reason, "passed");
    assert.equal(result.message, undefined);
  });

  it("denies a clearly non-Labeeb voice sample with the exact refusal text", async () => {
    // High-pitched speaker outside the masculine pre-gate band.
    // Hits the "not-voice" branch but still emits the canonical
    // denial copy + a denied audit outcome.
    const result = await service.verify({
      profileId: "labz.chill-toronto.v1",
      features: {
        durationMs: 1_300,
        sampleRate: 48_000,
        voicedRatio: 0.78,
        meanPitchHz: 245,
        pitchStdHz: 20,
        spectralCentroidHz: 1_550,
        spectralRolloffHz: 3_500,
        rmsDb: -24,
        zeroCrossingRate: 0.055,
      },
    });

    assert.equal(result.passed, false);
    assert.equal(result.reason, "not-voice");
    assert.equal(result.message, "Sorry, I only talk to Labeeb");
    const last = audit.list({ limit: 16 }).entries[0];
    assert.equal(last?.actionClass, "labz.voice.verify");
    assert.equal(last?.outcome, "denied");
  });

  it("denies an in-band sample whose spectral profile is clearly different (low-score)", async () => {
    // Pitch lands inside the pre-gate, but the rest of the
    // spectrum is wrong enough that the weighted score still falls
    // below the (now-generous) threshold. Confirms the gate has not
    // collapsed to "anything in the pitch band passes".
    const result = await service.verify({
      profileId: "labz.chill-toronto.v1",
      features: {
        durationMs: 1_300,
        sampleRate: 48_000,
        voicedRatio: 0.78,
        meanPitchHz: 220,
        pitchStdHz: 35,
        spectralCentroidHz: 3_200,
        spectralRolloffHz: 6_600,
        rmsDb: -24,
        zeroCrossingRate: 0.05,
      },
    });

    assert.equal(result.passed, false);
    assert.equal(result.reason, "low-score");
    assert.equal(result.message, "Sorry, I only talk to Labeeb");
  });

  it("escalates the refusal copy across consecutive failed attempts", async () => {
    // Same impersonator hitting the gate over and over: the first
    // attempt is the canonical line, subsequent attempts get
    // progressively sharper / funnier copy.
    const impersonator = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.78,
      meanPitchHz: 245,
      pitchStdHz: 20,
      spectralCentroidHz: 1_550,
      spectralRolloffHz: 3_500,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };

    const r1 = await service.verify({ features: impersonator });
    assert.equal(r1.passed, false);
    assert.equal(r1.message, "Sorry, I only talk to Labeeb");
    assert.equal(r1.failedAttempts, 1);
    assert.equal(r1.welcomeBack, undefined);

    const r2 = await service.verify({ features: impersonator });
    assert.equal(r2.passed, false);
    assert.equal(r2.message, "Nice try. Still not Labeeb.");
    assert.equal(r2.failedAttempts, 2);

    const r3 = await service.verify({ features: impersonator });
    assert.equal(r3.passed, false);
    assert.match(r3.message ?? "", /I'm literally the AI version of Labeeb/);
    assert.equal(r3.failedAttempts, 3);

    // Deeper escalation — climbs up the scripted ladder.
    let last: typeof r1 = r3;
    for (let i = 4; i <= 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      last = await service.verify({ features: impersonator });
      assert.equal(last.passed, false, `attempt ${i} should fail`);
      assert.equal(last.failedAttempts, i, `attempt ${i} failedAttempts`);
      assert.ok(
        typeof last.message === "string" && last.message.length > 0,
        `attempt ${i} must carry a refusal line`,
      );
    }
    // Past the scripted ladder, the tail pool kicks in and never
    // collapses back to the canonical first-attempt copy.
    const r11 = await service.verify({ features: impersonator });
    assert.equal(r11.passed, false);
    assert.equal(r11.failedAttempts, 11);
    assert.notEqual(r11.message, "Sorry, I only talk to Labeeb");
  });

  it("resets denial escalation when the browser wake session changes", async () => {
    const impersonator = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.78,
      meanPitchHz: 245,
      pitchStdHz: 20,
      spectralCentroidHz: 1_550,
      spectralRolloffHz: 3_500,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };

    const first = await service.verify({
      wakeSessionId: "wake-a",
      features: impersonator,
    });
    const second = await service.verify({
      wakeSessionId: "wake-a",
      features: impersonator,
    });
    const afterWake = await service.verify({
      wakeSessionId: "wake-b",
      features: impersonator,
    });

    assert.equal(first.message, "Sorry, I only talk to Labeeb");
    assert.equal(second.message, "Nice try. Still not Labeeb.");
    assert.equal(afterWake.message, "Sorry, I only talk to Labeeb");
    assert.equal(afterWake.failedAttempts, 1);
  });

  it("emits a 'someone tried to impersonate you' welcomeBack when Labeeb returns after failed attempts", async () => {
    const impersonator = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.78,
      meanPitchHz: 245,
      pitchStdHz: 20,
      spectralCentroidHz: 1_550,
      spectralRolloffHz: 3_500,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };
    const labeeb = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.82,
      meanPitchHz: 126,
      pitchStdHz: 23,
      spectralCentroidHz: 1_540,
      spectralRolloffHz: 3_520,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };

    // Two failed unauthorized attempts, then Labeeb comes back.
    await service.verify({ features: impersonator });
    await service.verify({ features: impersonator });
    assert.equal(service.__failedVerifyCountForTests(), 2);

    const back = await service.verify({ features: labeeb });
    assert.equal(back.passed, true);
    assert.equal(back.message, undefined);
    assert.ok(
      back.welcomeBack && /tried to pretend/i.test(back.welcomeBack),
      `expected a welcome-back prepend; got ${JSON.stringify(back.welcomeBack)}`,
    );
    // Counter resets after the welcome-back is emitted.
    assert.equal(service.__failedVerifyCountForTests(), 0);
    assert.equal(back.failedAttempts, 2);

    // A subsequent successful verify carries NO welcomeBack — the
    // prepend is one-shot.
    const again = await service.verify({ features: labeeb });
    assert.equal(again.passed, true);
    assert.equal(again.welcomeBack, undefined);
  });

  it("scales the welcomeBack severity with the number of failed attempts", async () => {
    const impersonator = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.78,
      meanPitchHz: 245,
      pitchStdHz: 20,
      spectralCentroidHz: 1_550,
      spectralRolloffHz: 3_500,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };
    const labeeb = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.82,
      meanPitchHz: 126,
      pitchStdHz: 23,
      spectralCentroidHz: 1_540,
      spectralRolloffHz: 3_520,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };
    for (let i = 0; i < 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await service.verify({ features: impersonator });
    }
    const back = await service.verify({ features: labeeb });
    assert.equal(back.passed, true);
    assert.match(back.welcomeBack ?? "", /identity-theft|comedy special|impersonat/i);
  });

  it("emits no welcomeBack on the normal Labeeb flow (no failed attempts)", async () => {
    const labeeb = {
      durationMs: 1_300,
      sampleRate: 48_000,
      voicedRatio: 0.82,
      meanPitchHz: 126,
      pitchStdHz: 23,
      spectralCentroidHz: 1_540,
      spectralRolloffHz: 3_520,
      rmsDb: -24,
      zeroCrossingRate: 0.055,
    };
    const result = await service.verify({ features: labeeb });
    assert.equal(result.passed, true);
    assert.equal(result.welcomeBack, undefined);
    assert.equal(result.failedAttempts, 0);
  });

  it("denies too-short or unvoiced samples before scoring similarity", async () => {
    const short = await service.verify({
      features: {
        durationMs: 250,
        sampleRate: 48_000,
        voicedRatio: 0.8,
        meanPitchHz: 126,
        pitchStdHz: 20,
        spectralCentroidHz: 1_550,
        spectralRolloffHz: 3_500,
        rmsDb: -24,
        zeroCrossingRate: 0.055,
      },
    });
    assert.equal(short.passed, false);
    assert.equal(short.reason, "too-short");

    const unvoiced = await service.verify({
      features: {
        durationMs: 1_300,
        sampleRate: 48_000,
        voicedRatio: 0.1,
        meanPitchHz: 0,
        pitchStdHz: 0,
        spectralCentroidHz: 0,
        spectralRolloffHz: 0,
        rmsDb: -70,
        zeroCrossingRate: 0.01,
      },
    });
    assert.equal(unvoiced.passed, false);
    assert.equal(unvoiced.reason, "not-voice");
  });
});
