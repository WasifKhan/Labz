import { describe, expect, it } from "vitest";

import { passiveVoiceCandidate } from "./passive";

describe("passive voice candidate filtering", () => {
  it("accepts direct Labz prompts and strips the wake phrase", () => {
    expect(passiveVoiceCandidate("Hey Labz, show my unread email")).toEqual({
      accepted: true,
      command: "show my unread email",
    });
    expect(passiveVoiceCandidate("Labz what is on my calendar?")).toEqual({
      accepted: true,
      command: "what is on my calendar?",
    });
  });

  it("ignores background conversation that is not addressed to Labz", () => {
    expect(passiveVoiceCandidate("show me the email")).toEqual({
      accepted: false,
      command: "",
    });
    expect(passiveVoiceCandidate("I think Labz is probably open")).toEqual({
      accepted: false,
      command: "",
    });
  });

  it("ignores wake-word noise that is not a prompt", () => {
    expect(passiveVoiceCandidate("Labz")).toEqual({
      accepted: false,
      command: "",
    });
    expect(passiveVoiceCandidate("Hey Labz that was weird")).toEqual({
      accepted: false,
      command: "",
    });
  });
});
