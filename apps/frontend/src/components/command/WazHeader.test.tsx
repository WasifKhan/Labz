// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { WakeupGreeting } from "../../lib/greeting";
import { emitVoiceStatus } from "../../lib/voice/status";
import { FocusProvider } from "../focus/context";
import { CommandProvider } from "./context";
import { WazHeader, __resetWakeupForTests } from "./WazHeader";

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

// Capture speak() calls without invoking real speech synthesis. jsdom
// doesn't ship `speechSynthesis`; we stub the minimal surface used by
// lib/voice.ts so we can assert the speak-once guarantee.
const speakCalls: string[] = [];

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  __resetWakeupForTests();
  speakCalls.length = 0;
  installFakeTts();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const noop = () => {};

interface FakeUtterance {
  text: string;
  voice?: unknown;
  rate?: number;
  pitch?: number;
  volume?: number;
}

function installFakeTts() {
  const w = window as unknown as {
    speechSynthesis: {
      getVoices: () => unknown[];
      speak: (u: FakeUtterance) => void;
      cancel: () => void;
      addEventListener?: () => void;
    };
    SpeechSynthesisUtterance: new (text: string) => FakeUtterance;
  };
  w.speechSynthesis = {
    getVoices: () => [],
    speak: (u: FakeUtterance) => {
      speakCalls.push(u.text);
    },
    cancel: () => {},
    addEventListener: () => {},
  };
  w.SpeechSynthesisUtterance = class implements FakeUtterance {
    text: string;
    voice?: unknown;
    rate?: number;
    pitch?: number;
    volume?: number;
    constructor(text: string) {
      this.text = text;
    }
  } as unknown as new (text: string) => FakeUtterance;
}

function renderHeader(greeting?: WakeupGreeting | null) {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>
          <WazHeader
            state="idle"
            onStateChange={noop}
            greeting={greeting ?? null}
          />
        </CommandProvider>
      </FocusProvider>,
    );
  });
}

/** Build a canned greeting for tests that don't care about the wording. */
function makeGreeting(message: string = "Hey Wasif."): WakeupGreeting {
  return {
    message,
    category: "welcome",
    shouldSpeak: true,
    debug: {
      timeOfDay: "morning",
      dayOfWeek: "Monday",
      isoDate: "2026-05-14",
      hadAppState: false,
      hadCurrentContext: false,
    },
  };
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

describe("WazHeader — wakeup greeting", () => {
  it("renders a wakeup greeting when one is supplied", () => {
    renderHeader(makeGreeting("Morning, Wasif. I've got the dashboard warmed up."));
    const greetingEl = container.querySelector<HTMLParagraphElement>(
      "[data-testid='waz-wakeup-greeting']",
    );
    expect(greetingEl).not.toBeNull();
    expect(greetingEl?.textContent ?? "").toMatch(/Wasif/);
    expect(
      greetingEl?.classList.contains("waz-header-reply-greeting"),
    ).toBe(true);
  });

  it("renders nothing while the greeting is still null (loading)", () => {
    renderHeader(null);
    expect(
      container.querySelector("[data-testid='waz-wakeup-greeting']"),
    ).toBeNull();
  });

  it("clears the greeting when the user starts typing", () => {
    renderHeader(makeGreeting());
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.waz-header-input",
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setter.call(input, "h");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      container.querySelector("[data-testid='waz-wakeup-greeting']"),
    ).toBeNull();
  });

  it("does not flicker when the parent updates the greeting prop", () => {
    renderHeader(makeGreeting("First."));
    // Parent re-renders with a different greeting object. The header
    // must keep showing the first one — it's a one-shot wakeup line.
    renderHeader(makeGreeting("Second."));
    const greetingEl = container.querySelector(
      "[data-testid='waz-wakeup-greeting']",
    );
    expect(greetingEl?.textContent).toBe("First.");
  });

  it("speaks the wakeup greeting at most once across remounts", () => {
    renderHeader(makeGreeting());
    expect(speakCalls.length).toBe(1);
    act(() => root.unmount());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    renderHeader(makeGreeting());
    expect(speakCalls.length).toBe(1);
  });

  it("does not speak when greeting.shouldSpeak is false", () => {
    const g = makeGreeting();
    g.shouldSpeak = false;
    renderHeader(g);
    expect(speakCalls.length).toBe(0);
  });

  it("surfaces a single sound action when the browser requires a gesture", () => {
    renderHeader(makeGreeting("Tap test."));
    act(() => {
      emitVoiceStatus({ reason: "autoplay-required", adapterId: "server-tts" });
    });
    const action = container.querySelector<HTMLButtonElement>(
      "button.waz-header-sound-action",
    );
    expect(action?.textContent).toBe("Enable sound");
  });
});
