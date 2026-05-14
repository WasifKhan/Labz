import { describe, expect, it } from "vitest";

import {
  computeNextFocus,
  isFocused,
  parseFocusHash,
  sameFocus,
  stringifyFocusHash,
} from "./context";
import type { FocusSelection } from "./types";

describe("isFocused", () => {
  const gmail: FocusSelection = { kind: "gmail-message", id: "m1" };

  it("returns false when focus is null", () => {
    expect(isFocused(null, gmail)).toBe(false);
  });

  it("returns true when kind + id match exactly", () => {
    expect(isFocused(gmail, gmail)).toBe(true);
    expect(isFocused({ kind: "gmail-message", id: "m1" }, { kind: "gmail-message", id: "m1" })).toBe(true);
  });

  it("returns false when only id matches but kind differs", () => {
    expect(
      isFocused({ kind: "drive-file", id: "m1" }, gmail),
    ).toBe(false);
  });

  it("returns false when only kind matches but id differs", () => {
    expect(
      isFocused({ kind: "gmail-message", id: "m2" }, gmail),
    ).toBe(false);
  });
});

describe("computeNextFocus (toggle reducer)", () => {
  const job: FocusSelection = { kind: "job", id: "cj-1" };
  const job2: FocusSelection = { kind: "job", id: "cj-2" };

  it("from null, picks the new selection", () => {
    expect(computeNextFocus(null, job)).toEqual(job);
  });

  it("from a different item, replaces", () => {
    expect(computeNextFocus(job, job2)).toEqual(job2);
  });

  it("from the same item, clears (toggle close)", () => {
    expect(computeNextFocus(job, job)).toBeNull();
  });

  it("from same kind different id, replaces (not toggle)", () => {
    expect(computeNextFocus({ kind: "job", id: "a" }, { kind: "job", id: "b" })).toEqual({
      kind: "job",
      id: "b",
    });
  });
});

describe("sameFocus", () => {
  it("two nulls are equal", () => {
    expect(sameFocus(null, null)).toBe(true);
  });
  it("null vs selection is not equal", () => {
    expect(sameFocus(null, { kind: "job", id: "a" })).toBe(false);
    expect(sameFocus({ kind: "job", id: "a" }, null)).toBe(false);
  });
  it("matching kind + id is equal regardless of payload", () => {
    expect(
      sameFocus(
        { kind: "job", id: "a" },
        // payload is renderer-internal and intentionally not part of identity
        { kind: "job", id: "a", payload: undefined },
      ),
    ).toBe(true);
  });
});

describe("stringifyFocusHash + parseFocusHash", () => {
  it("null round-trips through an empty string", () => {
    expect(stringifyFocusHash(null)).toBe("");
    expect(parseFocusHash("")).toBeNull();
  });

  it("URL-encodes the id so colons / slashes survive", () => {
    const sel: FocusSelection = {
      kind: "gmail-message",
      id: "thread/abc:123",
    };
    const hash = stringifyFocusHash(sel);
    expect(hash).toBe("focus=gmail-message:thread%2Fabc%3A123");
    expect(parseFocusHash(hash)).toEqual({
      kind: "gmail-message",
      id: "thread/abc:123",
    });
  });

  it("accepts a leading # on the hash string", () => {
    expect(parseFocusHash("#focus=job:cj-7")).toEqual({
      kind: "job",
      id: "cj-7",
    });
  });

  it("rejects unknown kinds (forward-compat against bookmarks)", () => {
    expect(parseFocusHash("focus=imaginary:abc")).toBeNull();
  });

  it("rejects malformed strings", () => {
    expect(parseFocusHash("focus=")).toBeNull();
    expect(parseFocusHash("focus=:abc")).toBeNull();
    expect(parseFocusHash("focus=job:")).toBeNull();
    // missing the `focus=` key
    expect(parseFocusHash("other=value")).toBeNull();
  });
});
