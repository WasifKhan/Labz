// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { AppearanceProvider, useAppearance } from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-app-theme");
  document.documentElement.removeAttribute("data-labzball-theme");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.localStorage.clear();
});

function Driver() {
  const appearance = useAppearance();
  (window as unknown as { __appearance: typeof appearance }).__appearance = appearance;
  return null;
}

function driver() {
  return (window as unknown as { __appearance: ReturnType<typeof useAppearance> }).__appearance;
}

function renderProvider() {
  act(() => {
    root.render(
      <AppearanceProvider>
        <Driver />
      </AppearanceProvider>,
    );
  });
}

describe("AppearanceProvider", () => {
  it("defaults to dark cyan LabzBall tokens", () => {
    renderProvider();

    expect(document.documentElement.dataset.appTheme).toBe("dark");
    expect(document.documentElement.dataset.labzballTheme).toBe("cyan");
    expect(document.documentElement.style.getPropertyValue("--labzball-core")).toBe("#23f3ff");
    expect(document.documentElement.style.getPropertyValue("--labzball-orbit-speed")).toBe("1");
  });

  it("persists app mode, LabzBall theme, and orbit speed", () => {
    renderProvider();

    act(() => {
      driver().setMode("light");
      driver().setLabzBallTheme("emerald");
      driver().setOrbitSpeed(1.6);
    });

    expect(document.documentElement.dataset.appTheme).toBe("light");
    expect(document.documentElement.dataset.labzballTheme).toBe("emerald");
    expect(document.documentElement.style.getPropertyValue("--labzball-orbit-speed")).toBe("1.6");
    expect(window.localStorage.getItem("labz.appearance.v1")).toContain('"labzBallTheme":"emerald"');

    act(() => root.unmount());
    root = createRoot(container);
    renderProvider();

    expect(driver().mode).toBe("light");
    expect(driver().labzBallTheme).toBe("emerald");
    expect(driver().orbitSpeed).toBe(1.6);
  });

  it("clamps orbit speed to safe animation bounds", () => {
    renderProvider();

    act(() => driver().setOrbitSpeed(99));
    expect(driver().orbitSpeed).toBe(1.85);
    expect(document.documentElement.style.getPropertyValue("--labzball-orbit-scale")).toBe(String(1 / 1.85));

    act(() => driver().setOrbitSpeed(-1));
    expect(driver().orbitSpeed).toBe(0.55);
  });
});
