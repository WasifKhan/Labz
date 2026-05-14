// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { FocusProvider, useFocus } from "./context";
import { FocusPanel } from "./FocusPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Smoke tests for the FocusPanel. The "Back to Waz" pattern has been
 * removed — Waz lives in the persistent header above this panel — so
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
        <FocusPanel />
        <Driver />
      </FocusProvider>,
    );
  });
}

function Driver() {
  const ctx = useFocus();
  (window as unknown as { __focus: typeof ctx }).__focus = ctx;
  return null;
}
function driver() {
  return (window as unknown as { __focus: ReturnType<typeof useFocus> }).__focus;
}

describe("FocusPanel", () => {
  it("renders the idle state when focus is null", () => {
    renderHome();
    const panel = container.querySelector(".focus-panel");
    expect(panel?.getAttribute("data-mode")).toBe("idle");
    // The "Back to Waz" affordance has been retired — Waz lives in
    // the persistent header above the panel.
    expect(container.querySelector(".focus-panel-close")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/Back to Waz/i);
  });

  it("switches to active mode (no Back button) when focus is set", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "job", id: "cj-test" }));
    const panel = container.querySelector(".focus-panel");
    expect(panel?.getAttribute("data-mode")).toBe("active");
    expect(container.querySelector(".focus-panel-close")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/Back to Waz/i);
  });

  it("Escape key clears focus (root-level keyboard handler)", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "job", id: "cj-test" }));
    expect(driver().focus).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(driver().focus).toBeNull();
  });

  it("Escape does NOT clear focus while typing in an input", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "job", id: "cj-test" }));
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

  it("hydrates from #focus=… on mount", () => {
    window.history.replaceState(null, "", "#focus=job:cj-from-url");
    renderHome();
    expect(driver().focus).toEqual({ kind: "job", id: "cj-from-url" });
  });

  it("writes #focus=… to the URL when focus changes", () => {
    renderHome();
    act(() => driver().setFocus({ kind: "gmail-message", id: "m9" }));
    expect(window.location.hash).toBe("#focus=gmail-message:m9");
    act(() => driver().clearFocus());
    expect(window.location.hash).toBe("");
  });
});
