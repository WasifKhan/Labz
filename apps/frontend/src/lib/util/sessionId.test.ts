// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { initializeLiveSession } from "./liveSession";
import { readSessionId, resetSessionId, writeSessionId } from "./sessionId";

describe("live chat session id", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetSessionId();
  });

  it("starts empty even when legacy localStorage contains a previous session", () => {
    window.localStorage.setItem("labz.chat.sessionId", "legacy-session-id");
    resetSessionId();

    expect(readSessionId()).toBeNull();
    expect(window.localStorage.getItem("labz.chat.sessionId")).toBeNull();
  });

  it("latches only for the current app instance", () => {
    writeSessionId("current-session-id");
    expect(readSessionId()).toBe("current-session-id");
    expect(window.localStorage.getItem("labz.chat.sessionId")).toBeNull();

    resetSessionId();
    expect(readSessionId()).toBeNull();
  });

  it("initializes a clean live session without stripping unrelated hashes", () => {
    writeSessionId("current-session-id");
    window.history.replaceState(null, "", "/#focus=gmail-message:old");
    initializeLiveSession();
    expect(readSessionId()).toBeNull();
    expect(window.location.hash).toBe("");

    window.history.replaceState(null, "", "/#section=docs");
    initializeLiveSession();
    expect(window.location.hash).toBe("#section=docs");
  });
});
