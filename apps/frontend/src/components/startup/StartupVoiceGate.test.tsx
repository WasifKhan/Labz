// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";

import { __resetStartupVoiceForTests } from "../../lib/voice/startup";

import { StartupVoiceGate } from "./StartupVoiceGate";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  __resetStartupVoiceForTests();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  __resetStartupVoiceForTests();
});

function renderGate({ strict = false }: { strict?: boolean } = {}) {
  const gate = (
    <StartupVoiceGate>
      <div data-testid="main-experience">main</div>
    </StartupVoiceGate>
  );
  act(() => {
    root.render(strict ? <StrictMode>{gate}</StrictMode> : gate);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("StartupVoiceGate", () => {
  // Voice startup is owned by `LabzHeader` now: it speaks the
  // personalized wakeup greeting on the first user gesture and
  // surfaces an explicit "Tap to enable Labz voice" button when
  // autoplay is blocked. The gate stays as a stable mount point
  // only, with no voice side-effects of its own.
  it("renders children immediately", async () => {
    renderGate();
    await flush();
    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
  });

  it("does not surface a voice failure message of its own", async () => {
    renderGate();
    await flush();
    expect(container.textContent ?? "").not.toMatch(/Voice playback failed/);
    expect(container.textContent ?? "").not.toMatch(/Labz voice/i);
  });

  it("mounts cleanly under React StrictMode", async () => {
    renderGate({ strict: true });
    await flush();
    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
  });
});
