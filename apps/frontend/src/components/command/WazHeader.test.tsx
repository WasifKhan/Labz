// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { FocusProvider } from "../focus/context";
import { CommandProvider } from "./context";
import { WazHeader } from "./WazHeader";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Smoke tests for the persistent Waz header.
 *
 * Three properties matter here:
 *   1. It mounts inside FocusProvider + CommandProvider without
 *      throwing.
 *   2. It does NOT carry the retired helper copy ("Speak to Waz",
 *      "Ask Waz anything", "Press Enter to send", "Audio").
 *   3. It exposes an accessible command input and a send button.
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

const noop = () => {};

function renderHeader() {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>
          <WazHeader state="idle" onStateChange={noop} />
        </CommandProvider>
      </FocusProvider>,
    );
  });
}

describe("WazHeader", () => {
  it("renders the command input and a send button", () => {
    renderHeader();
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.waz-header-input",
    );
    expect(input).not.toBeNull();
    expect(input?.getAttribute("aria-label")).toBe("Command input");
    const send = container.querySelector<HTMLButtonElement>(
      "button.waz-header-send",
    );
    expect(send).not.toBeNull();
    expect(send?.getAttribute("aria-label")).toBe("Send command");
  });

  it("does not render retired onboarding/helper copy", () => {
    renderHeader();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Speak to Waz/i);
    expect(text).not.toMatch(/Ask Waz anything/i);
    expect(text).not.toMatch(/Press Enter to send/i);
    expect(text).not.toMatch(/^Audio$/i);
    expect(text).not.toMatch(/audit-logged via/i);
    // And the input must not carry placeholder helper copy.
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.waz-header-input",
    );
    expect(input?.placeholder ?? "").toBe("");
  });

  it("disables the send button when the input is empty", () => {
    renderHeader();
    const send = container.querySelector<HTMLButtonElement>(
      "button.waz-header-send",
    );
    expect(send?.disabled).toBe(true);
  });

  it("does not render a 'Back to Waz' affordance — Waz is the header", () => {
    renderHeader();
    expect(container.textContent ?? "").not.toMatch(/Back to Waz/i);
    expect(container.querySelector(".focus-panel-close")).toBeNull();
  });
});
