// Web Speech adapter — speaks via the browser's SpeechSynthesis API.
//
// This is the only adapter active today. It honours the abstract
// VoiceProfile delivery params (translating `pitchShift`/`pitchHzTarget`
// into Web Speech's 0–2 pitch unit, and `speakingRate` into its
// 0.5–2.0 rate unit) and walks the profile's voice-name hints to pick
// the best available platform voice. Every failure is a silent no-op —
// voice is best-effort by design.

import {
  webSpeechPitchFor,
  webSpeechRateFor,
  type VoiceProfile,
} from "../profile";
import { applyPronunciationHintsForSpeech } from "../pronunciation";
import { emitVoiceStatus } from "../status";

import type {
  SpeakOptions,
  VoiceAdapter,
  VoiceValidationOptions,
  VoiceValidationResult,
} from "./types";

interface WebSpeechWindow {
  speechSynthesis: {
    getVoices(): SpeechSynthesisVoice[];
    speak(u: SpeechSynthesisUtterance): void;
    cancel(): void;
    addEventListener?: (
      type: string,
      listener: () => void,
      options?: { once?: boolean },
    ) => void;
  };
}

function getWindow(): WebSpeechWindow | null {
  if (typeof window === "undefined") return null;
  if (!("speechSynthesis" in window)) return null;
  if (typeof SpeechSynthesisUtterance === "undefined") return null;
  return window as unknown as WebSpeechWindow;
}

export class WebSpeechAdapter implements VoiceAdapter {
  readonly id = "web-speech";
  private pickedVoice: SpeechSynthesisVoice | null = null;
  private listenerAttached = false;
  private pickedFor: string | null = null;

  isAvailable(): boolean {
    return getWindow() !== null;
  }

  speak(text: string, profile: VoiceProfile, opts: SpeakOptions = {}): void {
    const w = getWindow();
    if (!w) {
      emitVoiceStatus({
        reason: "audio-engine-not-initialized",
        adapterId: this.id,
        detail: { stage: "availability" },
      });
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      emitVoiceStatus({
        reason: "voice-started",
        adapterId: this.id,
        detail: { stage: "speech-synthesis", textChars: trimmed.length },
      });
      if (opts.interrupt) w.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(
        applyPronunciationHintsForSpeech(trimmed),
      );
      const voice = this.ensureVoice(profile);
      if (voice) u.voice = voice;
      u.rate = clamp(webSpeechRateFor(profile), 0.5, 2.0);
      u.pitch = clamp(webSpeechPitchFor(profile), 0.0, 2.0);
      u.volume = clamp(profile.delivery.volume, 0.0, 1.0);
      u.lang = voice?.lang ?? profile.language;
      w.speechSynthesis.speak(u);
      emitVoiceStatus({
        reason: "voice-ready",
        adapterId: this.id,
        detail: { stage: "speech-synthesis" },
      });
    } catch {
      emitVoiceStatus({
        reason: "voice-playback-failure",
        adapterId: this.id,
        detail: { stage: "speech-synthesis" },
      });
      // Best-effort. Voice never blocks the UI.
    }
  }

  async validate(
    text: string,
    profile: VoiceProfile,
    _opts: VoiceValidationOptions = {},
  ): Promise<VoiceValidationResult> {
    const w = getWindow();
    if (!w) return this.result("no-adapter", { stage: "availability" });
    const trimmed = text.trim();
    if (!trimmed) return this.result("unknown-failure", { stage: "empty-text" });

    try {
      const u = new SpeechSynthesisUtterance(
        applyPronunciationHintsForSpeech(trimmed),
      );
      const voice = this.ensureVoice(profile);
      if (voice) u.voice = voice;
      u.rate = clamp(webSpeechRateFor(profile), 0.5, 2.0);
      u.pitch = clamp(webSpeechPitchFor(profile), 0.0, 2.0);
      u.volume = clamp(profile.delivery.volume, 0.0, 1.0);
      u.lang = voice?.lang ?? profile.language;

      const started = new Promise<VoiceValidationResult>((resolve) => {
        let settled = false;
        const finish = (result: VoiceValidationResult) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        u.onstart = () => finish(this.result("ready", { stage: "speech-synthesis" }));
        u.onerror = () =>
          finish(this.result("playback-failure", { stage: "speech-synthesis" }));
        window.setTimeout(
          () => finish(this.result("ready", { stage: "speech-synthesis-timeout" })),
          250,
        );
      });
      w.speechSynthesis.cancel();
      w.speechSynthesis.speak(u);
      const result = await started;
      emitVoiceStatus({
        reason: result.status === "ready" ? "voice-ready" : "voice-playback-failure",
        adapterId: this.id,
        detail: result.detail,
      });
      return result;
    } catch {
      emitVoiceStatus({
        reason: "voice-playback-failure",
        adapterId: this.id,
        detail: { stage: "speech-synthesis" },
      });
      return this.result("playback-failure", { stage: "speech-synthesis" });
    }
  }

  cancel(): void {
    const w = getWindow();
    if (!w) return;
    try {
      w.speechSynthesis.cancel();
    } catch {
      // Silent — see speak().
    }
  }

  private result(
    status: VoiceValidationResult["status"],
    detail?: Record<string, string | number | boolean>,
  ): VoiceValidationResult {
    return { status, adapterId: this.id, detail };
  }

  private ensureVoice(profile: VoiceProfile): SpeechSynthesisVoice | null {
    // Re-pick when the profile id changes (future profile-switching).
    if (this.pickedVoice && this.pickedFor === profile.id) return this.pickedVoice;
    const w = getWindow();
    if (!w) return null;
    const voice = pickVoice(w.speechSynthesis.getVoices(), profile);
    if (voice) {
      this.pickedVoice = voice;
      this.pickedFor = profile.id;
      return voice;
    }
    // Some browsers populate voices asynchronously.
    if (!this.listenerAttached) {
      this.listenerAttached = true;
      try {
        w.speechSynthesis.addEventListener?.(
          "voiceschanged",
          () => {
            const v = pickVoice(w.speechSynthesis.getVoices(), profile);
            if (v) {
              this.pickedVoice = v;
              this.pickedFor = profile.id;
            }
          },
          { once: true },
        );
      } catch {
        // Some environments don't expose addEventListener on synth.
      }
    }
    return null;
  }
}

// Locale preference, most-to-least preferred. Labz is North American
// (Canadian-leaning), so en-CA wins, then en-US, then any other
// en-* (en-AU, en-IN, etc.) as a far-back fallback. en-GB is
// explicitly NOT preferred — it's the regression we're correcting.
const PREFERRED_LOCALES: ReadonlyArray<RegExp> = [
  /^en[-_]ca\b/i, // English (Canada)
  /^en[-_]us\b/i, // English (United States)
];

// en-* locales we want to AVOID picking, even if the platform reports
// the voice as English. en-GB / en-AU / en-IE / en-ZA are dropped
// from the pool before name matching so a UK "Daniel" can't win.
const AVOIDED_LOCALES: ReadonlyArray<RegExp> = [
  /^en[-_]gb\b/i,
  /^en[-_]au\b/i,
  /^en[-_]ie\b/i,
  /^en[-_]za\b/i,
  /^en[-_]nz\b/i,
  /^en[-_]in\b/i,
];

function isAvoided(lang: string): boolean {
  return AVOIDED_LOCALES.some((re) => re.test(lang));
}

function localeRank(lang: string): number {
  for (let i = 0; i < PREFERRED_LOCALES.length; i++) {
    const re = PREFERRED_LOCALES[i] as RegExp;
    if (re.test(lang)) return i;
  }
  // Any other English locale that isn't explicitly avoided sits
  // behind the preferred set.
  if (/^en\b/i.test(lang)) return PREFERRED_LOCALES.length;
  return PREFERRED_LOCALES.length + 1;
}

function pickVoice(
  voices: SpeechSynthesisVoice[],
  profile: VoiceProfile,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  // Build the candidate pool: prefer the profile's exact language
  // tag, then any non-avoided English locale. Avoided locales
  // (en-GB / en-AU / …) are only used as a last resort if the
  // platform has nothing else.
  const exact = voices.filter((v) =>
    new RegExp(`^${escapeRegExp(profile.language)}`, "i").test(v.lang),
  );
  const acceptable = voices.filter(
    (v) => /^en\b/i.test(v.lang) && !isAvoided(v.lang),
  );
  let pool = exact.length > 0 ? exact : acceptable;
  if (pool.length === 0) {
    // Platform has no acceptable English voice. Fall back to the
    // full list rather than refusing to speak — voice is best-effort.
    pool = voices;
  }
  // Sort the pool by locale preference so en-CA wins ties before
  // en-US, and either beats a leftover en-GB voice.
  const ranked = [...pool].sort(
    (a, b) => localeRank(a.lang) - localeRank(b.lang),
  );
  // 1. Exact name hit against profile.webSpeechVoiceHints (case-insensitive),
  //    walked in hint order. Within hits, the locale-ranked pool means a
  //    Canadian voice still wins over a US one when names tie.
  for (const hint of profile.webSpeechVoiceHints) {
    const re = new RegExp(`\\b${escapeRegExp(hint)}\\b`, "i");
    const hit = ranked.find((v) => re.test(v.name));
    if (hit) return hit;
  }
  // 2. Any voice flagged as "male" by the platform.
  const male = ranked.find((v) => /male/i.test(v.name));
  if (male) return male;
  // 3. First locale-ranked voice.
  return ranked[0] ?? null;
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return (lo + hi) / 2;
  return Math.min(hi, Math.max(lo, n));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
