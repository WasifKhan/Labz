import { describe, expect, it } from "vitest";

import {
  applyVoiceEnvOverrides,
  resolveVoiceProfileFromEnv,
  styleDirectionFor,
  VOICE_PROFILE_PRESETS,
  WASIF_ALIGNED_DEFAULT_PROFILE,
  WAZ_VOICE_PROFILE,
  webSpeechPitchFor,
  webSpeechRateFor,
} from "./profile";

/**
 * Profile invariants. The Waz voice profile is a product surface, not
 * an implementation detail — these tests freeze the character the rest
 * of the system relies on.
 */
describe("WAZ_VOICE_PROFILE (wasif-aligned-default)", () => {
  it("declares Waz's stable identity", () => {
    expect(WAZ_VOICE_PROFILE.id).toMatch(/^waz\./);
    expect(WAZ_VOICE_PROFILE.description.toLowerCase()).toContain("waz");
    expect(WAZ_VOICE_PROFILE.language).toMatch(/^en/i);
  });

  it("is registered as a named preset", () => {
    expect(VOICE_PROFILE_PRESETS["wasif-aligned-default"]).toBe(
      WASIF_ALIGNED_DEFAULT_PROFILE,
    );
    expect(WAZ_VOICE_PROFILE).toBe(WASIF_ALIGNED_DEFAULT_PROFILE);
  });

  it("targets a mid-range masculine pitch (~105–140 Hz)", () => {
    const d = WAZ_VOICE_PROFILE.delivery;
    expect(d.pitchHzTarget).toBeGreaterThanOrEqual(100);
    expect(d.pitchHzTarget).toBeLessThanOrEqual(145);
    // No aggressive semitone shift either direction — mid-range, not deep.
    expect(d.pitchShift).toBeGreaterThanOrEqual(-2);
    expect(d.pitchShift).toBeLessThanOrEqual(2);
  });

  it("uses a moderate-to-slightly-upbeat speaking rate", () => {
    const d = WAZ_VOICE_PROFILE.delivery;
    expect(d.speakingRate).toBeGreaterThanOrEqual(1.0);
    expect(d.speakingRate).toBeLessThanOrEqual(1.1);
  });

  it("is warm, steady, and mildly varied — not flat, not theatrical", () => {
    const d = WAZ_VOICE_PROFILE.delivery;
    expect(d.energy).toBe("moderate");
    expect(d.warmth).toBe("warm");
    expect(d.prosodyVariation).toBe("mild");
    expect(d.pauseStyle).toBe("natural");
    // Stability biased toward consistency, with room to breathe.
    expect(d.stability).toBeGreaterThanOrEqual(0.5);
    expect(d.stability).toBeLessThanOrEqual(0.85);
  });

  it("captures the character notes Waz must convey", () => {
    const text = WAZ_VOICE_PROFILE.characterNotes.join(" ").toLowerCase();
    expect(text).toMatch(/(calm|composed|confident)/);
    expect(text).toMatch(/(warm|warmth)/);
    expect(text).toMatch(/(mid-range|masculine)/);
    // Explicit anti-pattern guards.
    expect(text).toMatch(/no.*(theatrical|trailer|radio|villain|cartoon)/);
    expect(text).toMatch(/no.*(celebrity|character|actor|imitation)/);
    expect(text).toMatch(/avoid.*(breathy|nasal|metallic|cinematic)/);
  });

  it("supplies provider-agnostic Web Speech voice hints, none branded", () => {
    expect(WAZ_VOICE_PROFILE.webSpeechVoiceHints.length).toBeGreaterThan(2);
    const lower = WAZ_VOICE_PROFILE.webSpeechVoiceHints.map((s) => s.toLowerCase());
    for (const banned of [
      "jarvis",
      "siri",
      "alexa",
      "cortana",
      "morgan",
      "freeman",
      "obama",
    ]) {
      expect(lower).not.toContain(banned);
    }
  });

  it("caps utterances so voice never narrates", () => {
    expect(WAZ_VOICE_PROFILE.maxUtteranceChars).toBeGreaterThan(80);
    expect(WAZ_VOICE_PROFILE.maxUtteranceChars).toBeLessThanOrEqual(280);
  });

  it("carries a free-text style prompt for neural-TTS adapters", () => {
    const p = WAZ_VOICE_PROFILE.stylePrompt.toLowerCase();
    expect(p).toContain("warm");
    expect(p).toContain("calm");
    expect(p).toContain("masculine");
    expect(p).toContain("mid-range");
    expect(p).toMatch(/(avoid|never).*(theatrical|robotic|breathy|deep|enthusiastic)/);
  });

  it("renders a style direction that surfaces the character and the prompt", () => {
    const direction = styleDirectionFor(WAZ_VOICE_PROFILE);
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
    const pitch = webSpeechPitchFor(WAZ_VOICE_PROFILE);
    const rate = webSpeechRateFor(WAZ_VOICE_PROFILE);
    // Mid-range target → close to neutral pitch (1.0) in Web Speech units.
    expect(pitch).toBeGreaterThan(0.9);
    expect(pitch).toBeLessThan(1.1);
    expect(rate).toBeCloseTo(WAZ_VOICE_PROFILE.delivery.speakingRate, 5);
  });

  it("clamps a pathological pitch shift instead of producing chipmunk speech", () => {
    const wild = {
      ...WAZ_VOICE_PROFILE,
      delivery: { ...WAZ_VOICE_PROFILE.delivery, pitchShift: 50 },
    };
    const pitch = webSpeechPitchFor(wild);
    expect(pitch).toBeLessThanOrEqual(1.3);
    expect(pitch).toBeGreaterThanOrEqual(0.7);
  });

  it("clamps a pathological speaking rate", () => {
    const wild = {
      ...WAZ_VOICE_PROFILE,
      delivery: { ...WAZ_VOICE_PROFILE.delivery, speakingRate: 99 },
    };
    expect(webSpeechRateFor(wild)).toBeLessThanOrEqual(1.6);
  });
});

describe("applyVoiceEnvOverrides", () => {
  it("returns the base profile when env is empty", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {});
    expect(out).toEqual(WAZ_VOICE_PROFILE);
  });

  it("applies numeric overrides for pitch shift, hz target, rate, stability", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {
      VITE_WAZ_VOICE_PITCH_SHIFT: "-1.5",
      VITE_WAZ_VOICE_PITCH_HZ: "112",
      VITE_WAZ_VOICE_RATE: "1.06",
      VITE_WAZ_VOICE_STABILITY: "0.8",
    });
    expect(out.delivery.pitchShift).toBe(-1.5);
    expect(out.delivery.pitchHzTarget).toBe(112);
    expect(out.delivery.speakingRate).toBe(1.06);
    expect(out.delivery.stability).toBe(0.8);
  });

  it("applies enum overrides", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {
      VITE_WAZ_VOICE_WARMTH: "subtle",
      VITE_WAZ_VOICE_ENERGY: "low",
      VITE_WAZ_VOICE_PROSODY: "moderate",
      VITE_WAZ_VOICE_PAUSE: "deliberate",
    });
    expect(out.delivery.warmth).toBe("subtle");
    expect(out.delivery.energy).toBe("low");
    expect(out.delivery.prosodyVariation).toBe("moderate");
    expect(out.delivery.pauseStyle).toBe("deliberate");
  });

  it("clamps out-of-band numeric overrides to safe bands", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {
      VITE_WAZ_VOICE_PITCH_SHIFT: "99",
      VITE_WAZ_VOICE_PITCH_HZ: "9999",
      VITE_WAZ_VOICE_RATE: "99",
      VITE_WAZ_VOICE_STABILITY: "99",
    });
    expect(out.delivery.pitchShift).toBeLessThanOrEqual(6);
    expect(out.delivery.pitchHzTarget).toBeLessThanOrEqual(220);
    expect(out.delivery.speakingRate).toBeLessThanOrEqual(1.6);
    expect(out.delivery.stability).toBeLessThanOrEqual(1);
  });

  it("ignores garbage values and keeps the preset defaults", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {
      VITE_WAZ_VOICE_RATE: "not-a-number",
      VITE_WAZ_VOICE_WARMTH: "spicy",
      VITE_WAZ_VOICE_ENERGY: "",
    });
    expect(out.delivery.speakingRate).toBe(WAZ_VOICE_PROFILE.delivery.speakingRate);
    expect(out.delivery.warmth).toBe(WAZ_VOICE_PROFILE.delivery.warmth);
    expect(out.delivery.energy).toBe(WAZ_VOICE_PROFILE.delivery.energy);
  });

  it("falls back to the base profile when an unknown preset is requested", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {
      VITE_WAZ_VOICE_PROFILE: "definitely-not-real",
    });
    expect(out.id).toBe(WAZ_VOICE_PROFILE.id);
  });

  it("can select a named preset", () => {
    const out = applyVoiceEnvOverrides(WAZ_VOICE_PROFILE, {
      VITE_WAZ_VOICE_PROFILE: "wasif-aligned-default",
    });
    expect(out.id).toBe("waz.wasif-aligned-default.v1");
  });
});

describe("resolveVoiceProfileFromEnv", () => {
  it("loads the canonical preset by default in the test env", () => {
    const out = resolveVoiceProfileFromEnv();
    expect(out.id).toBe(WAZ_VOICE_PROFILE.id);
  });
});
