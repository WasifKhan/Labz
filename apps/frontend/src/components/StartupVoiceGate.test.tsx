// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  __resetStartupVoiceForTests,
  __setStartupVoiceValidatorForTests,
} from "../lib/voice/startup";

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
  it("renders children immediately while starting voice validation", async () => {
    const validator = vi.fn(async () => ({
      status: "ready" as const,
      adapterId: "server-tts",
    }));
    __setStartupVoiceValidatorForTests(validator);
    renderGate();
    await flush();

    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
    expect(validator).toHaveBeenCalledTimes(1);
    expect(validator).toHaveBeenCalledWith(
      expect.objectContaining({ userInitiated: false }),
    );
  });

  it("fires the startup announcement without waiting for a gesture", async () => {
    const validator = vi.fn(async () => ({
      status: "ready" as const,
      adapterId: "server-tts",
    }));
    __setStartupVoiceValidatorForTests(validator);
    renderGate();
    await flush();

    expect(validator).toHaveBeenCalledTimes(1);
    expect(validator).toHaveBeenCalledWith(
      expect.objectContaining({ userInitiated: false }),
    );
  });

  it("coalesces repeated mounts through startup voice state", async () => {
    const validator = vi.fn(async () => ({
      status: "ready" as const,
      adapterId: "server-tts",
    }));
    __setStartupVoiceValidatorForTests(validator);
    renderGate();
    await flush();

    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    renderGate();
    await flush();

    expect(validator).toHaveBeenCalledTimes(1);
  });

  it("keeps the main experience mounted even when validation fails", async () => {
    __setStartupVoiceValidatorForTests(async () => ({
      status: "playback-failure",
      adapterId: "server-tts",
      message: "Waz received audio but could not play it.",
    }));
    renderGate();
    await flush();

    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
    expect(container.textContent).not.toMatch(/Voice playback failed/);
  });

  it("attaches listeners cleanly under React StrictMode", async () => {
    const validator = vi.fn(async () => ({
      status: "ready" as const,
      adapterId: "server-tts",
    }));
    __setStartupVoiceValidatorForTests(validator);
    renderGate({ strict: true });
    await flush();

    expect(validator).toHaveBeenCalledTimes(1);
  });
});
