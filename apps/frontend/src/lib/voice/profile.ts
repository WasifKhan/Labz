// Voice profile — the provider-agnostic definition of how Waz sounds.
//
// This is the single source of truth for Waz's vocal character. The
// Voice Agent reads it; adapters (Web Speech today, a future server-
// side neural-TTS adapter) map the abstract delivery params to whichever
// units their backend expects.
//
// Discipline:
//   - Waz's branded voice — not a biometric clone of Wasif. The intent
//     is "AI Wasif" (warm, mid-range, calm, masculine, self-aware), not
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
 * Targets a chill, laid-back, young-adult North American (Toronto-
 * area cadence) masculine speaking voice (~95–125 Hz fundamental).
 * Reads unhurried, conversational, and easy — like a friend texting
 * back, not a customer-support bot or a news-anchor.
 *
 * Honest delivery ceiling:
 *   - On Web Speech (the only active adapter today), every shipped
 *     voice is engineered to read "news-anchor" — there is no
 *     "young adult / laid-back" preset to pick. The hint order +
 *     pitch / rate / pause tuning below squeeze the most relaxed
 *     read out of what the browser offers, but the truly chill
 *     young-adult delivery the rest of this file describes requires
 *     a neural-TTS adapter (see `ServerTtsAdapter`, ADR-pending).
 *   - The character / style fields below are written for that
 *     future neural-TTS adapter to consume verbatim via
 *     `VoiceAgent#styleDirection()` — no rewrite needed when the
 *     adapter lands.
 *
 * Explicit non-goals:
 *   - Not British. UK English voices ("Daniel", "Oliver", "Arthur",
 *     "Tony", "Ryan") stay out of the hint list and out of the
 *     locale pool.
 *   - Not an imitation of any real person. Public-figure references
 *     guide *region* and *cadence* only — never identity. Do not
 *     name a public figure as the voice target anywhere in code,
 *     docs, UI strings, or comments.
 *
 * Tune iteratively via env vars; see `resolveVoiceProfileFromEnv`.
 */
export const WASIF_ALIGNED_DEFAULT_PROFILE: VoiceProfile = {
  // Aligned with the backend persona id (`waz.chill-toronto.v1` —
  // see `apps/backend/src/services/persona.ts`). When either side
  // changes character, both ids move together so the audit trail is
  // meaningful.
  id: "waz.chill-toronto.v1",
  description:
    "Waz — AI Wasif in a chill, laid-back, young-adult Canadian (Toronto-area) masculine voice. Casual, warm, lightly playful; AI version, not assistant.",
  characterNotes: [
    "Young-adult masculine voice — reads early/mid-twenties, not a 40-year-old broadcaster.",
    "Mid-low pitch range (~95–125 Hz fundamental). Relaxed register, not deep cinematic bass.",
    "Toronto-area North American cadence — slightly drawn-out vowels on emphasized words, never a put-on accent.",
    "Laid-back, unhurried, casually confident — never urgent, never salesy.",
    "Conversational and easy, like AI Wasif texting real Wasif back — not a host, news-anchor, or customer-support agent.",
    "Warm and playful by default — small dry smile in the voice. Light teasing energy is welcome when Wasif's tone is casual; back off the moment he sounds serious, stressed, or in a hurry.",
    "Subtle warmth without bubbly enthusiasm. Cool naturally, not performed.",
    "No British, Australian, or other non-North-American accent.",
    "No professional, polished assistant tone. No radio-host, movie-trailer, villain, or cartoonish energy.",
    "No celebrity, character, or actor imitation — broad regional cadence only.",
    "Avoid breathy, nasal, metallic, or overly deep cinematic delivery.",
    "Avoid forced slang or exaggerated regional phrasing. Lean understated — a small \"yeah\" or \"for sure\" beats stacking slang.",
  ],
  styleGuide: [
    "Sound like Waz — AI Wasif — not an assistant on a clock.",
    "Pace is unhurried and conversational — roughly 140–160 wpm, slightly under neutral.",
    "Subtle, understated prosody. Land the key word and move on; never pitch-up at the end.",
    "Easy, slightly long pauses between clauses — give thoughts room to breathe.",
    "Low-key steady energy — calm, not sleepy; chill, not flat.",
    "Articulate clearly without sounding formal, polished, or stiff. Contractions over full forms (\"I'll\", \"you're\", \"that's\").",
    "Pronounce Wasif as Wa-sif: open with a soft Wa/Was sound, " +
      "not a hard Waz. Keep the second syllable short as sif, " +
      "flowing naturally as one name rather than Waz-if.",
    "One thought per utterance when possible. Short over long. Casual over correct.",
    "Greet relaxed and familiar (e.g., \"Yo Wasif — good to see you back.\" / \"Hey, you're back.\"). No assistant-speak.",
    "Light teasing is fine when the moment fits — drop it instantly if Wasif sounds frustrated, stressed, or serious.",
  ],
  stylePrompt:
    "Speak as Waz — AI Wasif. Chill, laid-back, " +
    "young-adult Toronto / GTA masculine voice, mid-low pitch " +
    "register. Sound like a close friend talking, not an " +
    "assistant or a news-anchor: unhurried pace (slightly under " +
    "neutral), generous natural pauses, understated emphasis, " +
    "warm and a little playful. Use contractions and casual " +
    "phrasing. A small dry smile in the voice is welcome; light " +
    "banter is fine when the moment is casual. Pronounce Wasif as " +
    "Wa-sif: open with a soft Wa/Was sound, not a hard Waz; keep " +
    "the second syllable short as sif, with only a slight natural " +
    "zif quality if it happens. Let the full name flow naturally " +
    "as Wa-sif, not Waz-if, Was-eef, or Wah-seef. Immediately " +
    "drop the playfulness if Wasif sounds frustrated, stressed, " +
    "or asks for a professional tone. Never use slurs, vulgarity, " +
    "or mean-spirited put-downs. Drop the polished, professional, " +
    "broadcaster tone. Avoid British or Australian pronunciation, " +
    "stiff assistant phrasing, robotic cadence, exaggerated " +
    "masculinity, theatrical or radio-host energy, and any " +
    "celebrity imitation. Cool naturally, never performed.",
  delivery: {
    // Mid-low band — relaxed register, not cinematic bass.
    pitchHzTarget: 108,
    // No semitone shift; we tune the band via Hz target so picked
    // voices keep their natural timbre.
    pitchShift: 0,
    // Slightly under neutral. Unhurried reads as "chill"; rushing
    // a Web Speech voice reads as "frantic assistant".
    speakingRate: 0.96,
    volume: 1.0,
    // Steady-low-key rather than animated.
    energy: "moderate",
    // Warmth without performance.
    warmth: "warm",
    // Mild intonation movement — land important words quietly.
    prosodyVariation: "mild",
    // A touch less than the default — let it breathe / vary a little
    // when a neural adapter is available.
    stability: 0.6,
    // Longer breath between clauses for the laid-back read.
    pauseStyle: "deliberate",
  },
  // Web Speech adapter walks this list in order; first hit wins.
  // For the laid-back young-adult read we want Microsoft's
  // "Natural" / "Online" neural voices ahead of the older
  // newsreader-style platform voices. Andrew / Brandon / Eric /
  // Liam are the most conversational young-adult-sounding males
  // in the Microsoft Edge en-US / en-CA voice set; macOS classics
  // ("Aaron" / "Alex") sit below them because they read older /
  // more formal. UK / AU names stay out — locale filter would
  // drop them anyway, but excluding them keeps intent visible.
  webSpeechVoiceHints: [
    // Microsoft Edge — young-adult-sounding Natural / Online voices.
    "Andrew Online",
    "Andrew",
    "Brandon Online",
    "Brandon",
    "Liam Online",
    "Liam",
    "Eric Online",
    "Eric",
    // Other en-US Natural male voices, mid-formality.
    "Christopher",
    "Davis",
    "Jason",
    // macOS en-US classics — older / more formal, but still NA male.
    "Aaron",
    "Evan",
    "Nicky",
    "Reed",
    "Tom",
    // Generic Chrome fallback.
    "Google US English",
    // Last-resort fallbacks.
    "Guy",
    "David",
    "Mark",
    "Alex",
  ],
  maxUtteranceChars: 240,
  // North American English. The Web Speech adapter prefers en-CA →
  // en-US → any non-avoided en-* locale, so en-GB voices are
  // deprioritised even when their name overlaps a hint.
  language: "en-CA",
};

/**
 * Backwards-compatible alias. Other modules in the response pipeline
 * import `WAZ_VOICE_PROFILE`; we keep the name stable and let the
 * preset behind it evolve through ADR.
 */
export const WAZ_VOICE_PROFILE: VoiceProfile = WASIF_ALIGNED_DEFAULT_PROFILE;

/** All built-in presets, keyed by short name. Extend through ADR.
 *  Two keys point at the canonical profile: the historical
 *  "wasif-aligned-default" so existing `.env` files keep working, and
 *  the persona-aligned "chill-toronto" name preferred for new config. */
export const VOICE_PROFILE_PRESETS: Readonly<Record<string, VoiceProfile>> = {
  "wasif-aligned-default": WASIF_ALIGNED_DEFAULT_PROFILE,
  "chill-toronto": WASIF_ALIGNED_DEFAULT_PROFILE,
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
