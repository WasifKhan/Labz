// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { FocusProvider, useFocus } from "./context";
import { FocusPanel } from "./FocusPanel";
import { CommandProvider, useCommand } from "../command/context";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Smoke tests for the FocusPanel. The "Back to Labz" pattern has been
 * removed — Labz lives in the persistent header above this panel — so
 * the tests assert that the close affordance is gone and that the
 * panel toggles between its `idle` and `active` modes based on focus
 * state. Escape-to-clear still works via FocusProvider.
 */

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderHome() {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>
          <FocusPanel />
          <Driver />
        </CommandProvider>
      </FocusProvider>,
    );
  });
}

function Driver() {
  const ctx = useFocus();
  const command = useCommand();
  (window as unknown as { __focus: typeof ctx }).__focus = ctx;
  (window as unknown as { __command: typeof command }).__command = command;
  return null;
}
function driver() {
  return (window as unknown as { __focus: ReturnType<typeof useFocus> }).__focus;
}
function commandDriver() {
  return (window as unknown as { __command: ReturnType<typeof useCommand> }).__command;
}

describe("FocusPanel", () => {
  it("renders the idle state when focus is null", () => {
    renderHome();
    const panel = container.querySelector(".focus-panel");
    expect(panel?.getAttribute("data-mode")).toBe("idle");
    // The "Back to Labz" affordance has been retired — Labz lives in
    // the persistent header above the panel.
    expect(container.querySelector(".focus-panel-close")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/Back to Labz/i);
  });

  it("switches to active mode (no Back button) when focus is set", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "gmail-message", id: "m-test" }));
    const panel = container.querySelector(".focus-panel");
    expect(panel?.getAttribute("data-mode")).toBe("active");
    expect(container.querySelector(".focus-panel-close")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/Back to Labz/i);
  });

  it("Escape key clears focus (root-level keyboard handler)", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "gmail-message", id: "m-test" }));
    expect(driver().focus).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(driver().focus).toBeNull();
  });

  it("Escape does NOT clear focus while typing in an input", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "gmail-message", id: "m-test" }));
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(driver().focus).not.toBeNull();
    input.remove();
  });

  it("ignores stale #focus=… on fresh mount so Labz starts idle", () => {
    window.history.replaceState(null, "", "#focus=gmail-message:m-from-url");
    renderHome();
    expect(driver().focus).toBeNull();
    expect(window.location.hash).toBe("");
    expect(container.querySelector(".focus-panel")?.getAttribute("data-mode")).toBe(
      "idle",
    );
  });

  it("writes #focus=… to the URL when focus changes", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "gmail-message", id: "m9" }));
    expect(window.location.hash).toBe("#focus=gmail-message:m9");
    act(() => driver().clearFocus());
    expect(window.location.hash).toBe("");
  });

  it("renders the current-session chat log in the idle panel", () => {
    renderHome();
    act(() => {
      commandDriver().appendSessionMessage({
        id: "u1",
        role: "user",
        speaker: "Labeeb",
        content: "Who is Mia?",
        status: "sent",
      });
      commandDriver().appendSessionMessage({
        id: "a1",
        role: "assistant",
        speaker: "Labz",
        content: "Mia is in your personal context.",
        status: "sent",
      });
    });
    expect(container.textContent ?? "").toMatch(/Labeeb/);
    expect(container.textContent ?? "").toMatch(/Who is Mia\?/);
    expect(container.textContent ?? "").toMatch(/Labz/);
    expect(container.textContent ?? "").toMatch(/Mia is in your personal context/);
    expect(
      container.querySelector('.focus-chat-message-user[data-side="outgoing"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('.focus-chat-message-assistant[data-side="incoming"]'),
    ).not.toBeNull();
  });

  it("returns to Wazball when focus and current-session messages are cleared", () => {
    renderHome();
    act(() => {
      driver().setFocus({ kind: "gmail-message", id: "m-test" });
      commandDriver().appendSessionMessage({
        id: "u1",
        role: "user",
        speaker: "Labeeb",
        content: "Open this email.",
        status: "sent",
      });
    });
    expect(container.querySelector(".focus-panel")?.getAttribute("data-mode")).toBe(
      "active",
    );

    act(() => {
      driver().clearFocus();
      commandDriver().clearSessionMessages();
    });

    expect(container.querySelector(".focus-panel")?.getAttribute("data-mode")).toBe(
      "idle",
    );
    expect(container.querySelector(".focus-idle")).not.toBeNull();
    expect(container.querySelector(".focus-chat-log")).toBeNull();
  });

  it("shows only top-level Claude bullets from assistant transcript output", () => {
    renderHome();
    act(() => {
      commandDriver().appendSessionMessage({
        id: "a-claude",
        role: "assistant",
        speaker: "Labz",
        content:
          "● Typecheck clean. Now tests.\n\n" +
          "Ran 1 shell command\n\n" +
          "● Baseline green. Now I'll read both files.\n\n" +
          "Searched for 2 patterns, read 1 file, ran 1 shell command\n" +
          "  ⎿ Loaded CLAUDE.md",
        status: "sent",
      });
    });

    const text = container.textContent ?? "";
    expect(text).toContain("● Typecheck clean. Now tests.");
    expect(text).toContain("● Baseline green. Now I'll read both files.");
    expect(text).not.toContain("Ran 1 shell command");
    expect(text).not.toContain("Searched for 2 patterns");
    expect(text).not.toContain("Loaded CLAUDE.md");
  });

  it("also accepts middle-dot Claude bullets", () => {
    renderHome();
    act(() => {
      commandDriver().appendSessionMessage({
        id: "a-claude-middle-dot",
        role: "assistant",
        speaker: "Labz",
        content:
          "• Reading 1 file...\n" +
          "  ⎿ src/services/google/drive-read.ts\n\n" +
          "• Typecheck clean.",
        status: "sent",
      });
    });

    const text = container.textContent ?? "";
    expect(text).toContain("● Reading 1 file...");
    expect(text).toContain("● Typecheck clean.");
    expect(text).not.toContain("drive-read.ts");
  });
});
