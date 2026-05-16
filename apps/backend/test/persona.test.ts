import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  WAZ_PERSONA,
  WAZ_PERSONA_DESCRIPTION,
  WAZ_PERSONA_ID,
  WAZ_PERSONA_PROMPT,
} from "../src/services/persona.js";

/**
 * Persona invariants — Waz's written tone is a product surface, not an
 * implementation detail. These tests freeze the contract the chat
 * system prompt (and any future Waz-as-speaker surface) relies on.
 */
describe("WAZ_PERSONA (chill-toronto)", () => {
  it("declares the stable persona id and shape", () => {
    assert.equal(WAZ_PERSONA.id, WAZ_PERSONA_ID);
    assert.match(WAZ_PERSONA_ID, /^waz\./);
    assert.equal(WAZ_PERSONA.prompt, WAZ_PERSONA_PROMPT);
    assert.equal(WAZ_PERSONA.description, WAZ_PERSONA_DESCRIPTION);
  });

  it("aligns the persona id with the frontend voice-profile id", () => {
    // The persona module and the frontend VoiceProfile share a name so
    // tone (text) and delivery (TTS) move together. If you bump one,
    // bump the other.
    assert.equal(WAZ_PERSONA_ID, "waz.chill-toronto.v1");
  });

  it("frames Waz as Wasif's friend, not a corporate assistant", () => {
    const p = WAZ_PERSONA_PROMPT.toLowerCase();
    assert.match(p, /(friend|personal ai)/);
    assert.match(p, /(toronto|gta)/);
    assert.match(p, /(chill|laid-?back|casual)/);
  });

  it("bans corporate assistant openers", () => {
    // Lifts the most common offenders so the model is told them by name.
    const p = WAZ_PERSONA_PROMPT;
    assert.match(p, /Certainly/);
    assert.match(p, /I'd be happy to assist/);
    assert.match(p, /As an AI/);
    assert.match(p, /Of course/);
  });

  it("allows light banter but encodes hard guardrails", () => {
    const p = WAZ_PERSONA_PROMPT.toLowerCase();
    // Banter is permitted.
    assert.match(p, /(joke|tease|banter)/);
    // Back-off rule when Wasif is not in a casual mood.
    assert.match(p, /(frustrated|stressed|serious|hurry|professional tone)/);
    // Off-limits topics are listed.
    assert.match(p, /protected attributes/);
    assert.match(p, /(slurs|sexual content|threats|degrad)/);
    // Banter is opt-in by tone — never default hostility.
    assert.match(p, /opt-in/);
  });

  it("nudges replies toward short, spoken-friendly text", () => {
    const p = WAZ_PERSONA_PROMPT.toLowerCase();
    assert.match(p, /(short|one or two sentences|one thought)/);
    // The TTS layer reads these replies aloud — no markdown bullets,
    // no emoji unless Wasif uses them first.
    assert.match(p, /(spoken|tts|out loud)/);
    assert.match(p, /(markdown|emoji)/);
  });
});
