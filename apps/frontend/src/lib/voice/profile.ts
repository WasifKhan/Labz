// Voice profile — the provider-agnostic definition of how Waz sounds.
//
// This is the single source of truth for Waz's vocal character. The
// Voice Agent reads it; adapters (Web Speech today, a future server-
// side neural-TTS adapter) map the abstract delivery params to whichever
// units their backend expects.
//
// Discipline:
//   - Waz's branded voice — not a biometric clone of Wasif. The intent
//     is "personally aligned" (warm, mid-range, calm, masculine), not
//     a deceptive identity copy.
//   - No celebrity, character, or actor imitation.
//   - No theatrical / radio-host / movie-trailer energy.
//   - Profile is read-only at runtime. Tuning happens via env vars
//     (see `resolveVoiceProfileFromEnv`) so the same delivery code
//     ships in dev and production.

/**
 * Provider-agnostic delivery parameters. Each adapter consumes the
 * subset it can express and ignores the rest.
 *
 *  - `pitchHzTarget`     baseline fundamental frequency in Hz. Used by
 *                        neural-TTS providers that accept an explicit
 *                        pitch target. Mid-range male sits ~105–140 Hz.
 *  - `pitchShift`        semitone shift from the picked voice's natural
 *                        pitch. Negative = deeper, positive = brighter.
 *  - `speakingRate`      speaking-rate multiplier; 1.0 = neutral pace.
 *  - `volume`            output volume, 0.0–1.0.
 *  - `energy`            coarse energy: low / moderate / high.
 *  - `warmth`            coarse warmth: neutral / subtle / warm.
 *  - `prosodyVariation`  intonation variation: flat / mild / moderate / vivid.
 *  - `stability`         consistency-vs-expressiveness axis for neural
 *                        TTS (e.g., ElevenLabs). 0.0–1.0; higher =
 *                        steadier, less expressive.
 *  - `pauseStyle`        clause-pause approach: minimal / natural / deliberate.
 */
export interface VoiceDelivery {
  pitchHzTarget: number;
  pitchShift: number;
  speakingRate: number;
  volume: number;
  energy: "low" | "moderate" | "high";
  warmth: "neutral" | "subtle" | "warm";
  prosodyVariation: "flat" | "mild" | "moderate" | "vivid";
  stability: number;
  pauseStyle: "minimal" | "natural" | "deliberate";
}

export interface VoiceProfile {
  /** Stable id — used in logs / audit, and to invalidate adapter caches. */
  id: string;
  /** One-line human description of the profile. */
  description: string;
  /**
   * Character notes — the human-readable definition of how Waz should
   * sound. Adapters with a "style prompt" surface (e.g., neural TTS)
   * concatenate these into the prompt; adapters without one ignore them.
   */
  characterNotes: readonly string[];
  /**
   * Delivery guidance phrased as direction notes for a voice actor.
   * Same usage as characterNotes; kept separate so character (what the
   * voice IS) and delivery (how a single utterance should land) can be
   * tuned independently.
   */
  styleGuide: readonly string[];
  /**
   * One-paragraph free-text direction passed to neural-TTS providers
   * that accept a style prompt. Kept short and behavioural — never
   * provider-branded. Web Speech ignores this.
   */
  stylePrompt: string;
  delivery: VoiceDelivery;
  /**
   * Preferred Web Speech voice names. The Web Speech adapter walks
   * this list in order; first hit wins. Names are platform-specific
   * (macOS / iOS / Chrome / Edge) — having a few candidates gives the
   * adapter a chance on each. No celebrity / character names.
   */
  webSpeechVoiceHints: readonly string[];
  /**
   * Hard cap for a single utterance. Voice is meant to be calm and
   * concise; longer text is truncated at speech-prep time without
   * changing the on-screen reply.
   */
  maxUtteranceChars: number;
  /** BCP-47 language tag for adapters that filter by language. */
  language: string;
}

/**
 * `wasif-aligned-default` — the canonical Waz voice.
 *
 * Targets a mid-range masculine speaking voice (~105–140 Hz),
 * warm/clear timbre, calm-but-not-flat prosody, moderate pace
 * (slightly above 1.0x). Avoids deep cinematic bass, breathy /
 * theatrical delivery, and bright "AI assistant" energy.
 *
 * Tune iteratively via env vars; see `resolveVoiceProfileFromEnv`.
 */
export const WASIF_ALIGNED_DEFAULT_PROFILE: VoiceProfile = {
  id: "waz.wasif-aligned-default.v1",
  description:
    "Waz — warm, calm, mid-range masculine voice with a relaxed personal-AI presence.",
  characterNotes: [
    "Mid-range masculine voice (~105–140 Hz fundamental).",
    "Warm, clear, neutral-resonant timbre.",
    "Calm, confident, and mature — never theatrical.",
    "Light friendliness without bubbly enthusiasm.",
    "Trustworthy and grounded.",
    "No radio-host, movie-trailer, villain, or cartoonish energy.",
    "No celebrity, character, or actor imitation.",
    "Avoid breathy, nasal, metallic, or overly deep cinematic delivery.",
  ],
  styleGuide: [
    "Sound like Wasif's personal AI companion, not a customer-support bot.",
    "Pace is moderate and conversational — roughly 150–180 wpm.",
    "Mildly varied prosody; emphasize key words naturally, never salesy.",
    "Short natural pauses between clauses; slightly longer before transitions.",
    "Steady, confident energy — neither monotone nor overly animated.",
    "Articulate clearly without sounding formal or stiff.",
    "One thought per utterance when possible. Land statements; avoid upspeak.",
  ],
  stylePrompt:
    "Speak in a warm, clear, calm, masculine mid-range voice. Use " +
    "moderate pacing, natural pauses, mild emphasis, steady confidence, " +
    "and relaxed conversational energy. Avoid sounding breathy, sharp, " +
    "robotic, overly deep, overly enthusiastic, or theatrical.",
  delivery: {
    // Target sits in the middle of the mid-range male band.
    pitchHzTarget: 118,
    // No semitone shift away from the picked voice's natural pitch —
    // pulling deeper made Waz read as "radio bass"; pushing higher
    // read as "AI assistant".
    pitchShift: 0,
    // A hair above neutral keeps Waz engaged without feeling rushed.
    speakingRate: 1.04,
    volume: 1.0,
    // Steady-confident rather than animated.
    energy: "moderate",
    // Genuinely warm, but not gushing.
    warmth: "warm",
    // Mild intonation movement — landing important words, never selling.
    prosodyVariation: "mild",
    // Bias toward consistency for neural TTS, with room to breathe.
    stability: 0.7,
    // Conservative SSML breaks between clauses for adapters that map this.
    pauseStyle: "natural",
  },
  webSpeechVoiceHints: [
    // macOS / iOS — natural male voices that read mid-range warm:
    "Daniel",
    "Aaron",
    "Reed",
    "Tom",
    "Oliver",
    "Arthur",
    "Liam",
    // Win/Edge equivalents:
    "Guy",
    "Tony",
    "James",
    "David",
    "Mark",
    "Ryan",
    // Generic fallbacks (kept last — avoid the overly-deep "Bruce" /
    // "Fred" voices that ship on older macOS systems).
    "Alex",
  ],
  maxUtteranceChars: 240,
  language: "en",
};

/**
 * Backwards-compatible alias. Other modules in the response pipeline
 * import `WAZ_VOICE_PROFILE`; we keep the name stable and let the
 * preset behind it evolve through ADR.
 */
export const WAZ_VOICE_PROFILE: VoiceProfile = WASIF_ALIGNED_DEFAULT_PROFILE;

/** All built-in presets, keyed by short name. Extend through ADR. */
export const VOICE_PROFILE_PRESETS: Readonly<Record<string, VoiceProfile>> = {
  "wasif-aligned-default": WASIF_ALIGNED_DEFAULT_PROFILE,
};

/**
 * Render the profile's character + style notes plus its style prompt
 * into a single block of free-text direction. Provider-agnostic;
 * adapters that don't consume prompts simply ignore it.
 */
export function styleDirectionFor(profile: VoiceProfile): string {
  const lines = [
    `Voice: ${profile.description}`,
    "Character:",
    ...profile.characterNotes.map((n) => `  - ${n}`),
    "Delivery:",
    ...profile.styleGuide.map((n) => `  - ${n}`),
    "Style prompt:",
    `  ${profile.stylePrompt}`,
  ];
  return lines.join("\n");
}

/**
 * Map a VoiceProfile to the Web Speech API's pitch unit (0–2, 1 = neutral).
 * The browser doesn't expose pitch in Hz, so we approximate from
 * `pitchShift` (semitones) using a soft per-semitone delta and fold in
 * a small bias from `pitchHzTarget` relative to a 120 Hz reference.
 *
 * Clamped to a conservative band so adapter swaps can't pitch Waz into
 * chipmunk territory through a typo in env config.
 */
export function webSpeechPitchFor(profile: VoiceProfile): number {
  const { pitchShift, pitchHzTarget } = profile.delivery;
  const semitoneTerm = pitchShift * 0.05;
  const hzTerm = (pitchHzTarget - 120) / 600;
  return clamp(1 + semitoneTerm + hzTerm, 0.7, 1.3);
}

/** Map a VoiceProfile to the Web Speech API's rate unit (0.5–2.0). */
export function webSpeechRateFor(profile: VoiceProfile): number {
  return clamp(profile.delivery.speakingRate, 0.6, 1.6);
}

// ---------------------------------------------------------------------
// Env-driven tuning
// ---------------------------------------------------------------------
//
// The voice agent can be iterated without code changes by setting Vite
// env vars in `.env`:
//
//   VITE_WAZ_VOICE_PROFILE        preset id (default: wasif-aligned-default)
//   VITE_WAZ_VOICE_PITCH_SHIFT    semitones (e.g., -1 for slightly deeper)
//   VITE_WAZ_VOICE_PITCH_HZ       Hz target (e.g., 110)
//   VITE_WAZ_VOICE_RATE           speaking-rate multiplier (e.g., 1.06)
//   VITE_WAZ_VOICE_STABILITY      0.0–1.0
//   VITE_WAZ_VOICE_WARMTH         neutral | subtle | warm
//   VITE_WAZ_VOICE_ENERGY         low | moderate | high
//   VITE_WAZ_VOICE_PROSODY        flat | mild | moderate | vivid
//   VITE_WAZ_VOICE_PAUSE          minimal | natural | deliberate
//
// Invalid values fall back to the preset; no error is raised. Voice
// tuning must never break the response pipeline.

interface VoiceEnvSource {
  readonly [key: string]: string | undefined;
}

/**
 * Apply env overrides on top of a base profile. Exposed for tests; the
 * production callpath uses `resolveVoiceProfileFromEnv` which reads
 * `import.meta.env`.
 */
export function applyVoiceEnvOverrides(
  base: VoiceProfile,
  env: VoiceEnvSource,
): VoiceProfile {
  const presetId = env.VITE_WAZ_VOICE_PROFILE?.trim();
  const preset =
    (presetId && VOICE_PROFILE_PRESETS[presetId]) || base;

  const pitchShift = numberOr(env.VITE_WAZ_VOICE_PITCH_SHIFT, preset.delivery.pitchShift);
  const pitchHz = numberOr(env.VITE_WAZ_VOICE_PITCH_HZ, preset.delivery.pitchHzTarget);
  const rate = numberOr(env.VITE_WAZ_VOICE_RATE, preset.delivery.speakingRate);
  const stability = numberOr(env.VITE_WAZ_VOICE_STABILITY, preset.delivery.stability);
  const warmth = enumOr(env.VITE_WAZ_VOICE_WARMTH, ["neutral", "subtle", "warm"], preset.delivery.warmth);
  const energy = enumOr(env.VITE_WAZ_VOICE_ENERGY, ["low", "moderate", "high"], preset.delivery.energy);
  const prosodyVariation = enumOr(
    env.VITE_WAZ_VOICE_PROSODY,
    ["flat", "mild", "moderate", "vivid"],
    preset.delivery.prosodyVariation,
  );
  const pauseStyle = enumOr(
    env.VITE_WAZ_VOICE_PAUSE,
    ["minimal", "natural", "deliberate"],
    preset.delivery.pauseStyle,
  );

  return {
    ...preset,
    delivery: {
      ...preset.delivery,
      pitchShift: clamp(pitchShift, -6, 6),
      pitchHzTarget: clamp(pitchHz, 70, 220),
      speakingRate: clamp(rate, 0.6, 1.6),
      stability: clamp(stability, 0, 1),
      warmth,
      energy,
      prosodyVariation,
      pauseStyle,
    },
  };
}

/**
 * Resolve the active profile from build-time Vite env vars. Called
 * once by the Voice Agent at first use. Falls back to the canonical
 * preset on any unreadable env (SSR, test, non-Vite host).
 */
export function resolveVoiceProfileFromEnv(): VoiceProfile {
  const env = readImportMetaEnv();
  if (!env) return WASIF_ALIGNED_DEFAULT_PROFILE;
  try {
    return applyVoiceEnvOverrides(WASIF_ALIGNED_DEFAULT_PROFILE, env);
  } catch {
    return WASIF_ALIGNED_DEFAULT_PROFILE;
  }
}

function readImportMetaEnv(): VoiceEnvSource | null {
  try {
    // import.meta.env is undefined in plain Node (tests) and SSR.
    const meta = (import.meta as unknown as { env?: VoiceEnvSource }).env;
    return meta ?? null;
  } catch {
    return null;
  }
}

function numberOr(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function enumOr<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  if (!raw) return fallback;
  const trimmed = raw.trim() as T;
  return allowed.includes(trimmed) ? trimmed : fallback;
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return (lo + hi) / 2;
  return Math.min(hi, Math.max(lo, n));
}
