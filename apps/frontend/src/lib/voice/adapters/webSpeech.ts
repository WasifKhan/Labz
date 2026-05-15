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

import type { SpeakOptions, VoiceAdapter } from "./types";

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
    if (!w) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      if (opts.interrupt) w.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(trimmed);
      const voice = this.ensureVoice(profile);
      if (voice) u.voice = voice;
      u.rate = clamp(webSpeechRateFor(profile), 0.5, 2.0);
      u.pitch = clamp(webSpeechPitchFor(profile), 0.0, 2.0);
      u.volume = clamp(profile.delivery.volume, 0.0, 1.0);
      u.lang = voice?.lang ?? profile.language;
      w.speechSynthesis.speak(u);
    } catch {
      // Best-effort. Voice never blocks the UI.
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

function pickVoice(
  voices: SpeechSynthesisVoice[],
  profile: VoiceProfile,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const langRe = new RegExp(`^${escapeRegExp(profile.language)}`, "i");
  const languageMatch = voices.filter((v) => langRe.test(v.lang));
  const pool = languageMatch.length > 0 ? languageMatch : voices;
  // 1. Exact name hit against profile.webSpeechVoiceHints (case-insensitive).
  for (const hint of profile.webSpeechVoiceHints) {
    const re = new RegExp(`\\b${escapeRegExp(hint)}\\b`, "i");
    const hit = pool.find((v) => re.test(v.name));
    if (hit) return hit;
  }
  // 2. Any voice flagged as "male" by the platform.
  const male = pool.find((v) => /male/i.test(v.name));
  if (male) return male;
  // 3. First language-matched voice.
  return pool[0] ?? null;
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return (lo + hi) / 2;
  return Math.min(hi, Math.max(lo, n));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
