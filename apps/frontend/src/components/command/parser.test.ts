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
  subject: "Re: Job opportunity",
  threadId: "t-1",
  onModify: noopModify,
};
const draftActiveNoDraft: ActiveContextDescriptor = {
  ...draftActive,
  hasDraft: false,
  draftBody: "",
};
const jobActive: ActiveContextDescriptor = {
  kind: "job",
  canonicalId: "cj-1",
  title: "Senior ML Engineer",
  company: "Ministry of Ontario",
  supports: ["apply"],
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
    expect(parseCommand("back to Waz", null)).toEqual({ kind: "clear" });
  });
});

describe("parseCommand — action verbs (require active focus)", () => {
  const focus: FocusSelection = { kind: "gmail-message", id: "m1" };
  const jobFocus: FocusSelection = { kind: "job", id: "cj-1" };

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

  it("'apply to this job' → apply action when a job is focused", () => {
    expect(parseCommand("apply to this job", jobFocus)).toEqual({
      kind: "action",
      action: "apply",
    });
    expect(parseCommand("Apply now", jobFocus)).toEqual({
      kind: "action",
      action: "apply",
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
    expect(parseCommand("apply now", null)).toEqual({
      kind: "chat",
      text: "apply now",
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

  it("'show the job details' → job open with empty query (first in list)", () => {
    expect(parseCommand("show the job details", null)).toEqual({
      kind: "open",
      focusKind: "job",
      query: "details",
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

describe("parseCommand — save_preference (ADR-0015)", () => {
  const focus: FocusSelection = { kind: "gmail-message", id: "m1" };

  it("extracts a compensation floor from 'remember I only want roles above 250K CAD'", () => {
    const out = parseCommand(
      "remember I only want roles above 250K CAD",
      focus,
      draftActive,
    );
    expect(out.kind).toBe("save_preference");
    if (out.kind !== "save_preference") return;
    expect(out.preference.key).toBe("jobs.compensation.floor");
    expect(out.preference.value).toEqual({
      amount: 250_000,
      currency: "CAD",
      basis: "annual",
    });
    expect(out.preference.note).toMatch(/250,000 CAD/);
    expect(out.alsoModifyActive).toBe(true);
  });

  it("extracts a USD compensation floor from 'at least $300,000 USD'", () => {
    const out = parseCommand(
      "I'm only interested in roles paying at least $300000 USD",
      focus,
      draftActive,
    );
    expect(out.kind).toBe("save_preference");
    if (out.kind !== "save_preference") return;
    expect(out.preference.value).toEqual({
      amount: 300_000,
      currency: "USD",
      basis: "annual",
    });
  });

  it("does not save a preference when there's no active modifiable context AND the phrase wasn't explicit", () => {
    // Without an active modifiable context the preference still
    // extracts, but `alsoModifyActive` is false — the dispatcher
    // won't try to forward to a non-existent onModify.
    const out = parseCommand(
      "save: I only want roles above 250K CAD",
      focus,
      null,
    );
    expect(out.kind).toBe("save_preference");
    if (out.kind !== "save_preference") return;
    expect(out.alsoModifyActive).toBe(false);
  });

  it("does not fire on numbers that aren't comp floors", () => {
    expect(
      parseCommand("schedule a 30 minute call with John", focus, draftActive),
    ).toMatchObject({ kind: "modify_active" });
  });
});

describe("parseCommand — action with no active draft still falls through to modify", () => {
  it("'make this warmer' on a non-drafted message routes to modify_active (renderer starts a draft)", () => {
    const focus: FocusSelection = { kind: "gmail-message", id: "m1" };
    const out = parseCommand("make this warmer", focus, draftActiveNoDraft);
    expect(out).toEqual({ kind: "modify_active", hint: "make this warmer" });
  });
});

describe("parseCommand — jobs active context is non-modifiable today", () => {
  it("free-text falls to chat when the job descriptor has no onModify", () => {
    const focus: FocusSelection = { kind: "job", id: "cj-1" };
    expect(parseCommand("tell me more about this role", focus, jobActive)).toEqual({
      kind: "chat",
      text: "tell me more about this role",
    });
  });

  it("bare apply still fires", () => {
    const focus: FocusSelection = { kind: "job", id: "cj-1" };
    expect(parseCommand("apply to this job", focus, jobActive)).toEqual({
      kind: "action",
      action: "apply",
    });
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
    expect(makeSelection("job", "cj-1")).toEqual({ kind: "job", id: "cj-1" });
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
