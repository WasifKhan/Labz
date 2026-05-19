import { describe, expect, it } from "vitest";

import { prepareForSpeech, stripForSpeech, truncateToProfile } from "./prepare";
import { LABZ_VOICE_PROFILE, type VoiceProfile } from "./profile";

const profile: VoiceProfile = LABZ_VOICE_PROFILE;

/**
 * Speech preparation must be semantic-preserving: the prepared form
 * conveys the same information, only formatted so a TTS engine reads
 * it cleanly.
 */
describe("stripForSpeech", () => {
  it("removes markdown emphasis but keeps the words", () => {
    expect(stripForSpeech("**Done.** Sent the *reply*.")).toBe(
      "Done. Sent the reply.",
    );
  });

  it("unwraps markdown links to the visible label", () => {
    expect(stripForSpeech("See [the calendar](https://cal.example/x).")).toBe(
      "See the calendar.",
    );
  });

  it("replaces bare URLs with a placeholder so TTS doesn't dictate them", () => {
    expect(stripForSpeech("Open https://example.com/path?a=1 to confirm.")).toBe(
      "Open link to confirm.",
    );
  });

  it("strips heading hashes at the start of lines", () => {
    expect(stripForSpeech("# Status\n## All clear")).toBe("Status All clear");
  });

  it("drops fenced code blocks and keeps inline code text", () => {
    expect(
      stripForSpeech("Run ```bash\nls -la\n``` then check `status`."),
    ).toBe("Run then check status.");
  });

  it("collapses newlines and runs of whitespace to single spaces", () => {
    expect(stripForSpeech("Line one.\n\n   Line two.\tThree.")).toBe(
      "Line one. Line two. Three.",
    );
  });
});

describe("truncateToProfile", () => {
  it("returns short inputs unchanged", () => {
    expect(truncateToProfile("All set.", profile)).toBe("All set.");
  });

  it("truncates at a word boundary with an ellipsis", () => {
    const long = "a ".repeat(profile.maxUtteranceChars).trim();
    const out = truncateToProfile(long, profile);
    expect(out.length).toBeLessThanOrEqual(profile.maxUtteranceChars);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toMatch(/\s…$/);
  });

  it("handles input that is exactly one over the limit", () => {
    const exact = "x".repeat(profile.maxUtteranceChars + 1);
    const out = truncateToProfile(exact, profile);
    expect(out.length).toBeLessThanOrEqual(profile.maxUtteranceChars);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("prepareForSpeech", () => {
  it("strips formatting and truncates within the profile cap", () => {
    const input =
      "**Important.** " + "Steady so far — watching the important stuff. ".repeat(20);
    const out = prepareForSpeech(input, profile);
    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThanOrEqual(profile.maxUtteranceChars);
    // Asterisks gone, ellipsis appended.
    expect(out!).not.toMatch(/\*\*/);
    expect(out!.endsWith("…")).toBe(true);
    // The original information ("Important." + first beat) survives.
    expect(out!.toLowerCase()).toContain("important");
  });

  it("returns null for empty / whitespace-only / formatting-only input", () => {
    expect(prepareForSpeech("", profile)).toBeNull();
    expect(prepareForSpeech("   \n\t  ", profile)).toBeNull();
    expect(prepareForSpeech("```\n\n```", profile)).toBeNull();
    expect(prepareForSpeech("***", profile)).toBeNull();
  });

  it("preserves the surface meaning of a typical chat reply", () => {
    const reply =
      "Email sent. Threading preserved. Original message marked read.";
    expect(prepareForSpeech(reply, profile)).toBe(reply);
  });

  it("uses a natural La-beeb spoken form without changing unrelated text", () => {
    expect(
      prepareForSpeech(
        "Sorry, I only talk to Labeeb. Labeeb's voice is ready. labeeb@example.com stays literal.",
        profile,
      ),
    ).toBe(
      "Sorry, I only talk to La-beeb. La-beeb's voice is ready. labeeb@example.com stays literal.",
    );
  });
});
