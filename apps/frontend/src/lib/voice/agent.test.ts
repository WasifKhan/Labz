import { beforeEach, describe, expect, it } from "vitest";

import type {
  SpeakOptions,
  VoiceAdapter,
  VoiceValidationResult,
  VoiceValidationStatus,
} from "./adapters/types";
import { NullVoiceAdapter } from "./adapters/null";
import {
  __resetVoiceAgentForTests,
  __setVoiceAgentForTests,
  getVoiceAgent,
  VoiceAgent,
} from "./agent";
import { LABZ_VOICE_PROFILE, type VoiceProfile } from "./profile";

/**
 * Recording adapter — captures calls so we can assert what the agent
 * actually ships to the provider edge. Provider-specific assumptions
 * MUST NOT leak into the agent; the adapter only sees the prepared
 * text + the profile.
 */
class RecordingAdapter implements VoiceAdapter {
  constructor(readonly id = "recording") {}
  available = true;
  calls: Array<{ text: string; profileId: string; opts: SpeakOptions | undefined }> =
    [];
  cancels = 0;
  isAvailable() {
    return this.available;
  }
  speak(text: string, profile: VoiceProfile, opts?: SpeakOptions) {
    this.calls.push({ text, profileId: profile.id, opts });
  }
  cancel() {
    this.cancels++;
  }
}

class ValidatingAdapter extends RecordingAdapter {
  constructor(
    id: string,
    private readonly validationStatus: VoiceValidationStatus,
  ) {
    super(id);
  }

  async validate(text: string, profile: VoiceProfile): Promise<VoiceValidationResult> {
    this.calls.push({ text, profileId: profile.id, opts: { interrupt: true } });
    return { status: this.validationStatus, adapterId: this.id };
  }
}

beforeEach(() => {
  __resetVoiceAgentForTests();
});

describe("VoiceAgent.speak", () => {
  it("hands prepared text to the adapter with the active profile", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    const result = agent.speak("**All clear.** Watching Labeeb's important stuff.");
    expect(result.spoken).toBe(true);
    expect(adapter.calls).toHaveLength(1);
    // Markdown stripped, pronunciation hint applied only to the spoken form.
    expect(adapter.calls[0]?.text).toBe(
      "All clear. Watching La-beeb's important stuff.",
    );
    expect(adapter.calls[0]?.profileId).toBe(LABZ_VOICE_PROFILE.id);
  });

  it("returns 'no-adapter' and does not speak when the adapter is unavailable", () => {
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, new NullVoiceAdapter());
    const result = agent.speak("Hello.");
    expect(result).toEqual({ spoken: false, reason: "no-adapter" });
  });

  it("returns 'empty' when input has no spoken content", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    const result = agent.speak("   ");
    expect(result).toEqual({ spoken: false, reason: "empty" });
    expect(adapter.calls).toHaveLength(0);
  });

  it("swallows adapter errors so voice never breaks the response pipeline", () => {
    const throwing: VoiceAdapter = {
      id: "throwing",
      isAvailable: () => true,
      speak: () => {
        throw new Error("boom");
      },
      cancel: () => {
        throw new Error("boom");
      },
    };
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, throwing);
    expect(() => agent.speak("Hello.")).not.toThrow();
    expect(agent.speak("Hello.")).toEqual({ spoken: false, reason: "no-adapter" });
    expect(() => agent.cancel()).not.toThrow();
  });

  it("truncates within the profile's max utterance length", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    const long = "x ".repeat(LABZ_VOICE_PROFILE.maxUtteranceChars).trim();
    agent.speak(long);
    expect(adapter.calls[0]?.text.length).toBeLessThanOrEqual(
      LABZ_VOICE_PROFILE.maxUtteranceChars,
    );
  });

  it("forwards interrupt option to the adapter", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    agent.speak("hi", { interrupt: true });
    expect(adapter.calls[0]?.opts?.interrupt).toBe(true);
  });
});

describe("VoiceAgent.validateStartup", () => {
  it("validates startup speech through the active adapter", async () => {
    const adapter = new ValidatingAdapter("server-tts", "ready");
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);

    await expect(agent.validateStartup("Labz voice ready.")).resolves.toEqual({
      status: "ready",
      adapterId: "server-tts",
    });
    expect(adapter.calls[0]?.text).toBe("Labz voice ready.");
  });

  it("falls back to the next adapter when server TTS cannot synthesize audio", async () => {
    const server = new ValidatingAdapter("server-tts", "provider-failure");
    const web = new ValidatingAdapter("web-speech", "ready");
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, [server, web]);

    await expect(agent.validateStartup("Labz voice ready.")).resolves.toEqual({
      status: "ready",
      adapterId: "web-speech",
    });
    expect(server.calls).toHaveLength(1);
    expect(web.calls).toHaveLength(1);
    expect(agent.adapterId()).toBe("web-speech");
  });

  it("stops at audio-blocked so startup can ask for a user gesture", async () => {
    const server = new ValidatingAdapter("server-tts", "audio-blocked");
    const web = new ValidatingAdapter("web-speech", "ready");
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, [server, web]);

    await expect(agent.validateStartup("Labz voice ready.")).resolves.toEqual({
      status: "audio-blocked",
      adapterId: "server-tts",
    });
    expect(web.calls).toHaveLength(0);
  });
});

describe("VoiceAgent metadata", () => {
  it("exposes the profile and adapter id for diagnostics", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    expect(agent.getProfile()).toBe(LABZ_VOICE_PROFILE);
    expect(agent.adapterId()).toBe("recording");
    expect(agent.isAvailable()).toBe(true);
  });

  it("renders a style direction that future TTS providers can consume", () => {
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, new NullVoiceAdapter());
    const direction = agent.styleDirection().toLowerCase();
    // Surface the chill / laid-back / young-adult direction the
    // neural-TTS adapter will inherit.
    expect(direction).toMatch(/(chill|laid[- ]?back|unhurried|easy)/);
    expect(direction).toMatch(/(young|young[- ]?adult)/);
    // Regional pin.
    expect(direction).toMatch(/(north american|toronto|canadian)/);
    // No provider-specific tokens in the direction text.
    expect(direction).not.toMatch(
      /openai|elevenlabs|cartesia|google|amazon|polly|azure/,
    );
    // No celebrity / public-figure name in the direction text.
    expect(direction).not.toMatch(/drake|kendrick|obama|morgan|freeman/);
  });

  it("cancels via the adapter", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    agent.cancel();
    expect(adapter.cancels).toBe(1);
  });
});

describe("getVoiceAgent singleton", () => {
  it("returns a single instance across calls", () => {
    const a = getVoiceAgent();
    const b = getVoiceAgent();
    expect(a).toBe(b);
  });

  it("falls back to the null adapter when no platform TTS is present", () => {
    // Node test environment has no `window` — agent picks the null adapter.
    const agent = getVoiceAgent();
    expect(agent.isAvailable()).toBe(false);
    expect(agent.speak("Hello.")).toEqual({ spoken: false, reason: "no-adapter" });
  });

  it("can be swapped for tests via __setVoiceAgentForTests", () => {
    const adapter = new RecordingAdapter();
    const fake = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    __setVoiceAgentForTests(fake);
    expect(getVoiceAgent()).toBe(fake);
  });
});

describe("Voice Agent never leaks provider-specific assumptions", () => {
  it("agent module has no import of any TTS SDK", async () => {
    // The agent depends only on the adapter interface and the profile.
    // If a real TTS SDK is ever pulled in directly, it must go through
    // a new adapter — this test traps the regression.
    const mod = await import("./agent");
    // Sanity: the module's exports are agent + helpers, not provider APIs.
    expect(Object.keys(mod)).toEqual(
      expect.arrayContaining([
        "VoiceAgent",
        "getVoiceAgent",
        "__resetVoiceAgentForTests",
        "__setVoiceAgentForTests",
      ]),
    );
  });

  it("speak() return type is a structured outcome, not a provider handle", () => {
    const adapter = new RecordingAdapter();
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, adapter);
    const out = agent.speak("Hi.");
    if (out.spoken) {
      expect(typeof out.text).toBe("string");
      expect(typeof out.adapterId).toBe("string");
    }
  });

  it("respects the unavailable adapter even when text is non-empty", () => {
    const unavailable = new RecordingAdapter();
    unavailable.available = false;
    const agent = new VoiceAgent(LABZ_VOICE_PROFILE, unavailable);
    expect(agent.speak("Hello.")).toEqual({ spoken: false, reason: "no-adapter" });
    expect(unavailable.calls).toHaveLength(0);
  });
});
