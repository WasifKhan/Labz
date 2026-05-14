// Voice (TTS) abstraction for Waz.
//
// Speaks short utterances after meaningful actions. The provider is
// the browser's Web Speech API today; the public API is intentionally
// narrow so swapping in a server-side voice later is a one-file change.
//
// Discipline:
//   - Utterances are short. Renderers pass single short strings.
//   - Voice is non-blocking: every failure is swallowed.
//   - When the platform doesn't support TTS, callers don't break.

let preferredVoice: SpeechSynthesisVoice | null = null;
let voicesListenerAttached = false;

function isSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

// Prefer an English voice whose name maps to a deep / masculine timbre.
// macOS Daniel, Alex, Fred; iOS Aaron; Chrome "Google UK English Male" /
// "Google US English"; Edge "Guy" / "Tony". The list is best-effort —
// not every platform offers the same voices.
const PREFERRED_NAME_RE =
  /\b(daniel|alex|fred|aaron|bruce|reed|liam|arthur|oliver|tom|guy|tony|james|david|mark)\b/i;

function pickVoice(): SpeechSynthesisVoice | null {
  if (!isSupported()) return null;
  const all = window.speechSynthesis.getVoices();
  if (all.length === 0) return null;
  const english = all.filter((v) => /^en/i.test(v.lang));
  const pool = english.length > 0 ? english : all;
  return (
    pool.find((v) => PREFERRED_NAME_RE.test(v.name)) ??
    pool.find((v) => /male/i.test(v.name)) ??
    pool[0] ??
    null
  );
}

function ensureVoice(): SpeechSynthesisVoice | null {
  if (preferredVoice) return preferredVoice;
  if (!isSupported()) return null;
  const v = pickVoice();
  if (v) {
    preferredVoice = v;
    return v;
  }
  // Voices populate async on some browsers — listen once.
  if (!voicesListenerAttached) {
    voicesListenerAttached = true;
    try {
      window.speechSynthesis.addEventListener(
        "voiceschanged",
        () => {
          preferredVoice = pickVoice();
        },
        { once: true },
      );
    } catch {
      // Some implementations don't expose addEventListener; ignore.
    }
  }
  return null;
}

export function voiceAvailable(): boolean {
  return isSupported();
}

export interface SpeakOptions {
  /** If true, cancel any in-flight utterance before speaking. */
  interrupt?: boolean;
}

/** Speak a short utterance. Silent no-op when TTS isn't available. */
export function speak(text: string, opts: SpeakOptions = {}): void {
  if (!isSupported()) return;
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    const synth = window.speechSynthesis;
    if (opts.interrupt) synth.cancel();
    const u = new SpeechSynthesisUtterance(trimmed);
    const v = ensureVoice();
    if (v) u.voice = v;
    u.rate = 1.0;
    // Slightly lower pitch leans the default voice toward "deep" when no
    // truly masculine voice is available on the platform.
    u.pitch = 0.85;
    u.volume = 1.0;
    synth.speak(u);
  } catch {
    // TTS is best-effort; never throw out of speak().
  }
}

export function cancelSpeech(): void {
  if (!isSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Same as above — non-blocking.
  }
}
