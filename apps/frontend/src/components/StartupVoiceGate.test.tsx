// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  __resetStartupVoiceForTests,
  __setStartupVoiceValidatorForTests,
  type StartupVoiceGateState,
} from "../lib/voice/startup";

import { StartupVoiceGate } from "./StartupVoiceGate";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  __resetStartupVoiceForTests();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  __resetStartupVoiceForTests();
  vi.clearAllTimers();
  vi.useRealTimers();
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

async function passStartupGrace() {
  await act(async () => {
    vi.advanceTimersByTime(750);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("StartupVoiceGate", () => {
  it("blocks the main experience while startup voice validation is pending", () => {
    __setStartupVoiceValidatorForTests(() => new Promise(() => undefined));
    renderGate();

    expect(container.textContent).toMatch(/Starting Waz voice/);
    expect(container.querySelector("[data-testid='main-experience']")).toBeNull();
  });

  it("waits for a short boot grace period before validating voice playback", async () => {
    const validator = vi.fn(async () => ({
      status: "ready" as const,
      adapterId: "server-tts",
    }));
    __setStartupVoiceValidatorForTests(validator);
    renderGate();
    await flush();

    expect(validator).not.toHaveBeenCalled();
    expect(container.querySelector("[data-testid='main-experience']")).toBeNull();

    await passStartupGrace();

    expect(validator).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
  });

  it("still validates once after the grace period under React StrictMode", async () => {
    const validator = vi.fn(async () => ({
      status: "ready" as const,
      adapterId: "server-tts",
    }));
    __setStartupVoiceValidatorForTests(validator);
    renderGate({ strict: true });

    await passStartupGrace();

    expect(validator).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
  });

  it("opens the main experience only after voice validates as ready", async () => {
    __setStartupVoiceValidatorForTests(async () => ({
      status: "ready",
      adapterId: "server-tts",
    }));
    renderGate();
    await passStartupGrace();

    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
  });

  it("shows an explicit enable action when audio is blocked until user interaction", async () => {
    const states: StartupVoiceGateState[] = [
      {
        status: "audio-blocked",
        adapterId: "server-tts",
        message: "The browser blocked startup audio until you enable Waz voice.",
      },
      { status: "ready", adapterId: "server-tts" },
    ];
    __setStartupVoiceValidatorForTests(async (opts) => {
      expect(Boolean(opts?.userInitiated)).toBe(states.length === 1);
      return states.shift()!;
    });
    renderGate();
    await passStartupGrace();

    const button = container.querySelector<HTMLButtonElement>("button.auth-button");
    expect(button?.textContent).toBe("Enable Waz voice");
    expect(container.querySelector("[data-testid='main-experience']")).toBeNull();

    await act(async () => {
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector("[data-testid='main-experience']")).not.toBeNull();
  });

  it("keeps startup blocked and offers retry after TTS provider failure", async () => {
    __setStartupVoiceValidatorForTests(async () => ({
      status: "provider-failure",
      adapterId: "server-tts",
      message: "Waz could not synthesize startup speech.",
    }));
    renderGate();
    await passStartupGrace();

    expect(container.textContent).toMatch(/Voice provider failed/);
    expect(container.textContent).toMatch(/Waz could not synthesize startup speech/);
    expect(container.querySelector("[data-testid='main-experience']")).toBeNull();
    expect(container.querySelector<HTMLButtonElement>("button.auth-button")?.textContent).toBe(
      "Retry voice startup",
    );
  });
});
