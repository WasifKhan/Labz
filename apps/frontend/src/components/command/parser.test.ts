import { describe, expect, it } from "vitest";

import type { ActiveContextDescriptor } from "./context";
import { findEntry, makeSelection, parseCommand } from "./parser";
import type { FocusSelection } from "../focus/types";

const noopModify = async () => {};
const draftActive: ActiveContextDescriptor = {
  kind: "gmail-message-draft",
  messageId: "m1",
  hasDraft: true,
  draftBody: "Hi Cheshta, thanks for reaching out…",
  recipientAddress: "cheshta@example.com",
  subject: "Re: Catch-up",
  threadId: "t-1",
  onModify: noopModify,
};
const draftActiveNoDraft: ActiveContextDescriptor = {
  ...draftActive,
  hasDraft: false,
  draftBody: "",
};
describe("parseCommand — empty + clear", () => {
  it("returns noop on empty input", () => {
    expect(parseCommand("", null)).toEqual({ kind: "noop" });
    expect(parseCommand("   ", null)).toEqual({ kind: "noop" });
  });

  it("recognises 'back', 'home', 'clear', 'done' as clear", () => {
    expect(parseCommand("back", null)).toEqual({ kind: "clear" });
    expect(parseCommand("home", null)).toEqual({ kind: "clear" });
    expect(parseCommand("clear", null)).toEqual({ kind: "clear" });
    expect(parseCommand("done", null)).toEqual({ kind: "clear" });
    expect(parseCommand("back to Labz", null)).toEqual({ kind: "clear" });
  });
});

describe("parseCommand — action verbs (require active focus)", () => {
  const focus: FocusSelection = { kind: "gmail-message", id: "m1" };

  it("'send the email' → send action when an email is focused", () => {
    expect(parseCommand("send the email", focus)).toEqual({
      kind: "action",
      action: "send",
    });
    expect(parseCommand("Send it.", focus)).toEqual({
      kind: "action",
      action: "send",
    });
  });

  it("'draft a reply' → draft action", () => {
    expect(parseCommand("draft a reply", focus)).toEqual({
      kind: "action",
      action: "draft",
    });
    expect(parseCommand("prepare a draft", focus)).toEqual({
      kind: "action",
      action: "draft",
    });
  });

  it("'discard' / 'cancel' → cancel action", () => {
    expect(parseCommand("cancel", focus)).toEqual({
      kind: "action",
      action: "cancel",
    });
    expect(parseCommand("discard draft", focus)).toEqual({
      kind: "action",
      action: "cancel",
    });
  });

  it("action verbs with no focus fall back to chat", () => {
    expect(parseCommand("send the email", null)).toEqual({
      kind: "chat",
      text: "send the email",
    });
  });
});

describe("parseCommand — open <kind>", () => {
  it("'open my calendar event with John' → calendar-event open", () => {
    expect(parseCommand("open my calendar event with John", null)).toEqual({
      kind: "open",
      focusKind: "calendar-event",
      query: "John",
    });
  });

  it("'open X email' → gmail-message open", () => {
    expect(parseCommand("open X email", null)).toEqual({
      kind: "open",
      focusKind: "gmail-message",
      query: "X",
    });
  });

  it("'show recent transactions' → bank-account open", () => {
    expect(parseCommand("show recent transactions", null)).toEqual({
      kind: "open",
      focusKind: "bank-account",
      query: "",
    });
  });

  it("'open' alone with no kind hint falls through to chat", () => {
    expect(parseCommand("open", null)).toEqual({ kind: "chat", text: "open" });
  });
});

describe("parseCommand — chat fallback", () => {
  it("anything else is a chat message", () => {
    expect(parseCommand("what's my schedule today?", null)).toEqual({
      kind: "chat",
      text: "what's my schedule today?",
    });
  });
});

describe("parseCommand — modify_active (ADR-0015)", () => {
  const focus: FocusSelection = { kind: "gmail-message", id: "m1" };

  it("routes natural-language instructions to onModify when the active context exposes it", () => {
    expect(parseCommand("make it more concise", focus, draftActive)).toEqual({
      kind: "modify_active",
      hint: "make it more concise",
    });
    expect(parseCommand("make this warmer", focus, draftActive)).toEqual({
      kind: "modify_active",
      hint: "make this warmer",
    });
    expect(
      parseCommand("ask them whether this is remote", focus, draftActive),
    ).toEqual({
      kind: "modify_active",
      hint: "ask them whether this is remote",
    });
  });

  it("short bare verbs still win over modify_active when a handler exists", () => {
    // "send" alone should be an action, not modify_active.
    expect(parseCommand("send it", focus, draftActive)).toEqual({
      kind: "action",
      action: "send",
    });
    // "discard draft" → cancel.
    expect(parseCommand("discard draft", focus, draftActive)).toEqual({
      kind: "action",
      action: "cancel",
    });
  });

  it("a long sentence that begins with 'reply' is NOT eaten as a bare action", () => {
    // This is the failure mode the user called out: a longer reply-
    // shaped sentence should route to modify_active (or chat without
    // an active context), never to the bare action.
    expect(
      parseCommand("reply that I'm not interested in this role", focus, draftActive),
    ).toEqual({
      kind: "modify_active",
      hint: "reply that I'm not interested in this role",
    });
  });

  it("falls back to chat when there's no modifiable active context", () => {
    expect(parseCommand("make it more concise", focus, null)).toEqual({
      kind: "chat",
      text: "make it more concise",
    });
  });
});

describe("parseCommand — action with no active draft still falls through to modify", () => {
  it("'make this warmer' on a non-drafted message routes to modify_active (renderer starts a draft)", () => {
    const focus: FocusSelection = { kind: "gmail-message", id: "m1" };
    const out = parseCommand("make this warmer", focus, draftActiveNoDraft);
    expect(out).toEqual({ kind: "modify_active", hint: "make this warmer" });
  });
});

describe("findEntry", () => {
  const entries = [
    { id: "1", label: "Kinza's Birthday" },
    { id: "2", label: "1:1 with John" },
    { id: "3", label: "Sprint planning" },
  ];

  it("returns first entry on empty query", () => {
    expect(findEntry(entries, "")?.id).toBe("1");
  });

  it("exact match wins", () => {
    expect(findEntry(entries, "Sprint planning")?.id).toBe("3");
  });

  it("substring match", () => {
    expect(findEntry(entries, "John")?.id).toBe("2");
    expect(findEntry(entries, "birthday")?.id).toBe("1");
  });

  it("word-overlap fallback", () => {
    expect(findEntry(entries, "planning sprint")?.id).toBe("3");
  });

  it("returns null when nothing remotely matches", () => {
    expect(findEntry(entries, "xyzqqq")).toBeNull();
  });

  it("returns null for empty list", () => {
    expect(findEntry([], "anything")).toBeNull();
  });
});

describe("makeSelection", () => {
  it("builds a valid FocusSelection for every kind", () => {
    expect(makeSelection("gmail-message", "m1")).toEqual({
      kind: "gmail-message",
      id: "m1",
    });
    expect(makeSelection("calendar-event", "e1")).toEqual({
      kind: "calendar-event",
      id: "e1",
    });
    expect(makeSelection("drive-file", "f1")).toEqual({
      kind: "drive-file",
      id: "f1",
    });
    expect(makeSelection("bank-account", "a1")).toEqual({
      kind: "bank-account",
      id: "a1",
    });
    expect(makeSelection("approval", "ap-1")).toEqual({
      kind: "approval",
      id: "ap-1",
    });
  });
});
