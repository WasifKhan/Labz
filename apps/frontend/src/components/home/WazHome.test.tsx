// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { WazBrandButton, isBackgroundFocusResetTarget } from "./WazHome";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = "";
});

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html.trim();
  document.body.appendChild(host);
  const first = host.firstElementChild;
  if (!(first instanceof HTMLElement)) {
    throw new Error("test fixture did not create an element");
  }
  return first;
}

describe("WazHome background focus reset", () => {
  it("treats empty command-center space as background", () => {
    const center = mount(`<section class="waz-command-center"></section>`);
    expect(isBackgroundFocusResetTarget(center)).toBe(true);
  });

  it("does not treat rail widgets as background", () => {
    const module = mount(`
      <section class="rail-module">
        <button type="button">Open</button>
      </section>
    `);
    const button = module.querySelector("button");
    expect(isBackgroundFocusResetTarget(module)).toBe(false);
    expect(isBackgroundFocusResetTarget(button)).toBe(false);
  });

  it("does not treat the focus panel or Waz command bar as background", () => {
    const panel = mount(`<section class="focus-panel"></section>`);
    const header = mount(`<header class="waz-header"></header>`);
    expect(isBackgroundFocusResetTarget(panel)).toBe(false);
    expect(isBackgroundFocusResetTarget(header)).toBe(false);
  });

  it("treats center-column empty space around the panel as background", () => {
    const focusColumn = mount(`<div class="waz-focus"></div>`);
    expect(isBackgroundFocusResetTarget(focusColumn)).toBe(true);
  });
});

describe("WazBrandButton", () => {
  it("uses the shared WazBall visual and refreshes when either the mark or text is clicked", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    let refreshes = 0;

    act(() => {
      root.render(<WazBrandButton onRefresh={() => { refreshes += 1; }} />);
    });

    const button = host.querySelector("button.brand-refresh");
    expect(button).not.toBeNull();
    expect(button?.querySelector(".waz-presence")).not.toBeNull();

    const mark = host.querySelector(".brand-mark");
    const text = host.querySelector(".brand-name");
    act(() => {
      mark?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      text?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(refreshes).toBe(2);

    act(() => root.unmount());
    host.remove();
  });
});
