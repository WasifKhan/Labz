import { describe, expect, it } from "vitest";

import {
  applyVoiceEnvOverrides,
  resolveVoiceProfileFromEnv,
  styleDirectionFor,
  VOICE_PROFILE_PRESETS,
  LABEEB_ALIGNED_DEFAULT_PROFILE,
  LABZ_VOICE_PROFILE,
  webSpeechPitchFor,
  webSpeechRateFor,
} from "./profile";

/**
 * Profile invariants. The Labz voice profile is a product surface, not
 * an implementation detail — these tests freeze the character the rest
 * of the system relies on.
 */
describe("LABZ_VOICE_PROFILE (labeeb-aligned-default)", () => {
  it("declares Labz's stable identity", () => {
    expect(LABZ_VOICE_PROFILE.id).toMatch(/^labz\./);
    expect(LABZ_VOICE_PROFILE.description.toLowerCase()).toContain("labz");
    expect(LABZ_VOICE_PROFILE.language).toMatch(/^en/i);
  });

  it("pins a North American locale, not British or Australian", () => {
    expect(LABZ_VOICE_PROFILE.language).toMatch(/^en[-_](ca|us)/i);
    expect(LABZ_VOICE_PROFILE.language).not.toMatch(/^en[-_](gb|au|ie|nz|za|in)/i);
    const desc = LABZ_VOICE_PROFILE.description.toLowerCase();
    expect(desc).toMatch(/(north american|canadian)/);
  });

  it("is registered as a named preset", () => {
    expect(VOICE_PROFILE_PRESETS["labeeb-aligned-default"]).toBe(
      LABEEB_ALIGNED_DEFAULT_PROFILE,
    );
    expect(LABZ_VOICE_PROFILE).toBe(LABEEB_ALIGNED_DEFAULT_PROFILE);
  });

  it("targets a relaxed mid-low masculine pitch (~95–125 Hz)", () => {
    const d = LABZ_VOICE_PROFILE.delivery;
    expect(d.pitchHzTarget).toBeGreaterThanOrEqual(95);
    expect(d.pitchHzTarget).toBeLessThanOrEqual(130);
    // No aggressive semitone shift either direction — mid-low, not deep.
    expect(d.pitchShift).toBeGreaterThanOrEqual(-2);
    expect(d.pitchShift).toBeLessThanOrEqual(2);
  });

  it("uses an unhurried, slightly-under-neutral speaking rate (~140–160 wpm)", () => {
    const d = LABZ_VOICE_PROFILE.delivery;
    expect(d.speakingRate).toBeGreaterThanOrEqual(0.88);
    expect(d.speakingRate).toBeLessThanOrEqual(1.0);
  });

  it("is warm, low-key, and mildly varied — not flat, not theatrical", () => {
    const d = LABZ_VOICE_PROFILE.delivery;
    expect(d.energy).toBe("moderate");
    expect(d.warmth).toBe("warm");
    expect(d.prosodyVariation).toBe("mild");
    // Laid-back read needs room to breathe between clauses.
    expect(["natural", "deliberate"]).toContain(d.pauseStyle);
    // Stability biased toward consistency, with room to breathe.
    expect(d.stability).toBeGreaterThanOrEqual(0.5);
    expect(d.stability).toBeLessThanOrEqual(0.85);
  });

  it("captures the character notes Labz must convey", () => {
    const text = LABZ_VOICE_PROFILE.characterNotes.join(" ").toLowerCase();
    expect(text).toMatch(/(calm|chill|laid[- ]?back|unhurried|easy)/);
    expect(text).toMatch(/(young|early|mid)[- ]?(twenties|adult)/);
    expect(text).toMatch(/(warm|warmth)/);
    expect(text).toMatch(/(mid-low|mid-range|masculine)/);
    // Explicit regional + anti-pattern guards.
    expect(text).toMatch(/(north american|toronto|canadian)/);
    expect(text).toMatch(/no\s+british/);
    expect(text).toMatch(/no.*(theatrical|trailer|radio|villain|cartoon)/);
    expect(text).toMatch(/no.*(celebrity|character|actor|imitation)/);
    expect(text).toMatch(/avoid.*(breathy|nasal|metallic|cinematic)/);
    // Drop the polished broadcaster tone.
    expect(text).toMatch(/no\s+professional|polished/);
  });

  it("supplies provider-agnostic Web Speech voice hints, none branded", () => {
    expect(LABZ_VOICE_PROFILE.webSpeechVoiceHints.length).toBeGreaterThan(2);
    const lower = LABZ_VOICE_PROFILE.webSpeechVoiceHints.map((s) => s.toLowerCase());
    for (const banned of [
      "jarvis",
      "siri",
      "alexa",
      "cortana",
      "morgan",
      "freeman",
      "obama",
      "drake",
    ]) {
      expect(lower).not.toContain(banned);
    }
  });

  it("excludes UK / AU English voice hints that previously read as British", () => {
    const lower = LABZ_VOICE_PROFILE.webSpeechVoiceHints.map((s) => s.toLowerCase());
    // These voices ship as en-GB / en-AU on macOS / iOS / Edge and
    // were the source of the British-sounding regression.
    for (const ukOrAu of ["daniel", "oliver", "arthur", "tony", "ryan", "james"]) {
      expect(lower).not.toContain(ukOrAu);
    }
  });

  it("front-loads conversational young-adult North American male voice hints", () => {
    const hints = LABZ_VOICE_PROFILE.webSpeechVoiceHints;
    // The first hints must target Microsoft's "Natural" / "Online"
    // young-adult-sounding male voices (Andrew / Brandon / Liam / Eric)
    // ahead of older newsreader-style platform voices (Aaron / Alex).
    const head = hints.slice(0, 8).map((s) => s.toLowerCase());
    expect(head.some((h) => /andrew/.test(h))).toBe(true);
    expect(head.some((h) => /(brandon|liam|eric)/.test(h))).toBe(true);
    // Older / more formal voices may be present, but only as deeper
    // fallbacks — not in the first slot.
    expect(hints[0]?.toLowerCase()).not.toMatch(/(aaron|alex|guy|david|mark)/);
  });

  it("caps utterances so voice never narrates", () => {
    expect(LABZ_VOICE_PROFILE.maxUtteranceChars).toBeGreaterThan(80);
    expect(LABZ_VOICE_PROFILE.maxUtteranceChars).toBeLessThanOrEqual(280);
  });

  it("carries a free-text style prompt for neural-TTS adapters", () => {
    const p = LABZ_VOICE_PROFILE.stylePrompt.toLowerCase();
    expect(p).toMatch(/(chill|laid[- ]?back|unhurried|easy)/);
    expect(p).toMatch(/(young|young[- ]?adult)/);
    expect(p).toContain("masculine");
    expect(p).toMatch(/(mid-low|mid-range)/);
    // Regional pin.
    expect(p).toMatch(/(north american|toronto|canadian)/);
    // Anti-broadcaster / anti-British / anti-celebrity guard.
    expect(p).toMatch(/(avoid|never|drop)/);
    expect(p).toMatch(/british/);
    expect(p).toMatch(/(celebrity|imitation)/);
    expect(p).toMatch(/(polished|professional|broadcaster|news[- ]?anchor)/);
  });

  it("captures the chill-Toronto persona + banter guardrails in the style prompt", () => {
    const p = LABZ_VOICE_PROFILE.stylePrompt.toLowerCase();
    // Toronto / friend framing.
    expect(p).toMatch(/(toronto|gta)/);
    expect(p).toMatch(/(friend|personal)/);
    // Playfulness / banter is mentioned, with a back-off guard.
    expect(p).toMatch(/(playful|banter|smile)/);
    expect(p).toMatch(/(frustrated|stressed|serious)/);
    // Hard-line guardrails: no slurs / vulgarity / mean put-downs.
    expect(p).toMatch(/(slurs|vulgar|mean)/);
  });

  it("pins Labeeb pronunciation to a clear La-beeb form", () => {
    const direction = styleDirectionFor(LABZ_VOICE_PROFILE).toLowerCase();
    expect(direction).toContain("la-beeb");
    expect(direction).toMatch(/soft.*la|la.*soft/);
    expect(direction).toMatch(/second syllable.*beeb|beeb.*second syllable/);
    expect(direction).not.toMatch(/pronounce labeeb as was-if/);
  });

  it("character notes encode the banter back-off rule", () => {
    const text = LABZ_VOICE_PROFILE.characterNotes.join(" ").toLowerCase();
    expect(text).toMatch(/(playful|teasing|tease)/);
    expect(text).toMatch(/(back off|frustrated|stressed|serious|hurry)/);
  });

  it("renders a style direction that surfaces the character and the prompt", () => {
    const direction = styleDirectionFor(LABZ_VOICE_PROFILE);
    expect(direction).toContain("Voice:");
    expect(direction).toContain("Character:");
    expect(direction).toContain("Delivery:");
    expect(direction).toContain("Style prompt:");
    expect(direction.toLowerCase()).toContain("calm");
    expect(direction.toLowerCase()).toContain("warm");
    // No provider-specific tokens leaked into the direction text.
    expect(direction.toLowerCase()).not.toMatch(
      /openai|elevenlabs|cartesia|google|amazon|polly|azure/,
    );
  });
});

describe("Web Speech parameter mapping", () => {
  it("maps the default profile into a near-neutral pitch and slightly above 1.0 rate", () => {
    const pitch = webSpeechPitchFor(LABZ_VOICE_PROFILE);
    const rate = webSpeechRateFor(LABZ_VOICE_PROFILE);
    // Mid-range target → close to neutral pitch (1.0) in Web Speech units.
    expect(pitch).toBeGreaterThan(0.9);
    expect(pitch).toBeLessThan(1.1);
    expect(rate).toBeCloseTo(LABZ_VOICE_PROFILE.delivery.speakingRate, 5);
  });

  it("clamps a pathological pitch shift instead of producing chipmunk speech", () => {
    const wild = {
      ...LABZ_VOICE_PROFILE,
      delivery: { ...LABZ_VOICE_PROFILE.delivery, pitchShift: 50 },
    };
    const pitch = webSpeechPitchFor(wild);
    expect(pitch).toBeLessThanOrEqual(1.3);
    expect(pitch).toBeGreaterThanOrEqual(0.7);
  });

  it("clamps a pathological speaking rate", () => {
    const wild = {
      ...LABZ_VOICE_PROFILE,
      delivery: { ...LABZ_VOICE_PROFILE.delivery, speakingRate: 99 },
    };
    expect(webSpeechRateFor(wild)).toBeLessThanOrEqual(1.6);
  });
});

describe("applyVoiceEnvOverrides", () => {
  it("returns the base profile when env is empty", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {});
    expect(out).toEqual(LABZ_VOICE_PROFILE);
  });

  it("applies numeric overrides for pitch shift, hz target, rate, stability", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {
      VITE_LABZ_VOICE_PITCH_SHIFT: "-1.5",
      VITE_LABZ_VOICE_PITCH_HZ: "112",
      VITE_LABZ_VOICE_RATE: "1.06",
      VITE_LABZ_VOICE_STABILITY: "0.8",
    });
    expect(out.delivery.pitchShift).toBe(-1.5);
    expect(out.delivery.pitchHzTarget).toBe(112);
    expect(out.delivery.speakingRate).toBe(1.06);
    expect(out.delivery.stability).toBe(0.8);
  });

  it("applies enum overrides", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {
      VITE_LABZ_VOICE_WARMTH: "subtle",
      VITE_LABZ_VOICE_ENERGY: "low",
      VITE_LABZ_VOICE_PROSODY: "moderate",
      VITE_LABZ_VOICE_PAUSE: "deliberate",
    });
    expect(out.delivery.warmth).toBe("subtle");
    expect(out.delivery.energy).toBe("low");
    expect(out.delivery.prosodyVariation).toBe("moderate");
    expect(out.delivery.pauseStyle).toBe("deliberate");
  });

  it("clamps out-of-band numeric overrides to safe bands", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {
      VITE_LABZ_VOICE_PITCH_SHIFT: "99",
      VITE_LABZ_VOICE_PITCH_HZ: "9999",
      VITE_LABZ_VOICE_RATE: "99",
      VITE_LABZ_VOICE_STABILITY: "99",
    });
    expect(out.delivery.pitchShift).toBeLessThanOrEqual(6);
    expect(out.delivery.pitchHzTarget).toBeLessThanOrEqual(220);
    expect(out.delivery.speakingRate).toBeLessThanOrEqual(1.6);
    expect(out.delivery.stability).toBeLessThanOrEqual(1);
  });

  it("ignores garbage values and keeps the preset defaults", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {
      VITE_LABZ_VOICE_RATE: "not-a-number",
      VITE_LABZ_VOICE_WARMTH: "spicy",
      VITE_LABZ_VOICE_ENERGY: "",
    });
    expect(out.delivery.speakingRate).toBe(LABZ_VOICE_PROFILE.delivery.speakingRate);
    expect(out.delivery.warmth).toBe(LABZ_VOICE_PROFILE.delivery.warmth);
    expect(out.delivery.energy).toBe(LABZ_VOICE_PROFILE.delivery.energy);
  });

  it("falls back to the base profile when an unknown preset is requested", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {
      VITE_LABZ_VOICE_PROFILE: "definitely-not-real",
    });
    expect(out.id).toBe(LABZ_VOICE_PROFILE.id);
  });

  it("can select a named preset", () => {
    const out = applyVoiceEnvOverrides(LABZ_VOICE_PROFILE, {
      VITE_LABZ_VOICE_PROFILE: "labeeb-aligned-default",
    });
    expect(out.id).toBe("labz.chill-toronto.v1");
  });
});

describe("resolveVoiceProfileFromEnv", () => {
  it("loads the canonical preset by default in the test env", () => {
    const out = resolveVoiceProfileFromEnv();
    expect(out.id).toBe(LABZ_VOICE_PROFILE.id);
  });
});
