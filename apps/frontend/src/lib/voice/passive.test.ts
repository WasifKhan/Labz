import { describe, expect, it } from "vitest";

import { passiveVoiceCandidate } from "./passive";

describe("passive voice candidate filtering", () => {
  it("accepts direct Waz prompts and strips the wake phrase", () => {
    expect(passiveVoiceCandidate("Hey Waz, show my unread email")).toEqual({
      accepted: true,
      command: "show my unread email",
    });
    expect(passiveVoiceCandidate("Waz what is on my calendar?")).toEqual({
      accepted: true,
      command: "what is on my calendar?",
    });
  });

  it("ignores background conversation that is not addressed to Waz", () => {
    expect(passiveVoiceCandidate("show me the email")).toEqual({
      accepted: false,
      command: "",
    });
    expect(passiveVoiceCandidate("I think Waz is probably open")).toEqual({
      accepted: false,
      command: "",
    });
  });

  it("ignores wake-word noise that is not a prompt", () => {
    expect(passiveVoiceCandidate("Waz")).toEqual({
      accepted: false,
      command: "",
    });
    expect(passiveVoiceCandidate("Hey Waz that was weird")).toEqual({
      accepted: false,
      command: "",
    });
  });
});
