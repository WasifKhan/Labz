// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LABZ_VOICE_PROFILE } from "../profile";

import { WebSpeechAdapter } from "./webSpeech";

class FakeUtterance {
  text: string;
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  lang = "";
  onstart: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

const originalUtterance = globalThis.SpeechSynthesisUtterance;
const originalSpeechSynthesis = window.speechSynthesis;
const spoken: FakeUtterance[] = [];

beforeEach(() => {
  spoken.length = 0;
  (globalThis as unknown as {
    SpeechSynthesisUtterance: typeof SpeechSynthesisUtterance;
  }).SpeechSynthesisUtterance =
    FakeUtterance as unknown as typeof SpeechSynthesisUtterance;
  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: {
      getVoices: vi.fn(() => []),
      speak: vi.fn((u: FakeUtterance) => {
        spoken.push(u);
        u.onstart?.();
      }),
      cancel: vi.fn(),
      addEventListener: vi.fn(),
    },
  });
});

afterEach(() => {
  (globalThis as unknown as {
    SpeechSynthesisUtterance: typeof SpeechSynthesisUtterance;
  }).SpeechSynthesisUtterance = originalUtterance;
  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: originalSpeechSynthesis,
  });
  spoken.length = 0;
  vi.restoreAllMocks();
});

describe("WebSpeechAdapter", () => {
  it("applies the natural La-beeb pronunciation before browser speech", () => {
    const adapter = new WebSpeechAdapter();

    adapter.speak("Hey Labeeb. Labeeb's voice is ready.", LABZ_VOICE_PROFILE);

    expect(spoken[0]?.text).toBe("Hey La-beeb. La-beeb's voice is ready.");
  });
});
