// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { WakeupGreeting } from "../../lib/greeting";
import { __setVoiceCheckVerifierForTests } from "../../lib/voice/check";
import { __resetStartupVoiceForTests } from "../../lib/voice/startup";
import { FocusProvider } from "../focus/context";
import { CommandProvider, useCommand } from "./context";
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
let originalFetch: typeof fetch | undefined;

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
  __resetStartupVoiceForTests();
  __setVoiceCheckVerifierForTests(null);
  speakCalls.length = 0;
  originalFetch = globalThis.fetch;
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  installFakeTts();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = originalFetch!;
  __setVoiceCheckVerifierForTests(null);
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
          <Driver />
        </CommandProvider>
      </FocusProvider>,
    );
  });
}

function Driver() {
  const command = useCommand();
  (window as unknown as { __command: typeof command }).__command = command;
  return null;
}

function commandDriver() {
  return (window as unknown as { __command: ReturnType<typeof useCommand> }).__command;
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

  it("records typed chat turns in the current-session log", async () => {
    installChatFetch("Mia is in your diary-backed context.");
    renderHeader();
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.waz-header-input",
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setter.call(input, "Who is Mia?");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const messages = commandDriver().sessionMessages;
    expect(messages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Wasif:Who is Mia?",
      "Waz:Mia is in your diary-backed context.",
    ]);
  });

  it("hides Claude transcript subtext in the visible reply slot", async () => {
    installChatFetch(
      "● Typecheck clean. Now tests.\n\n" +
        "Ran 1 shell command\n\n" +
        "● Baseline green. Now I'll read both files.\n\n" +
        "Read 1 file, listed 1 directory.",
    );
    renderHeader();
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.waz-header-input",
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setter.call(input, "status");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const reply = container.querySelector(".waz-header-reply-ok");
    expect(reply?.textContent).toContain("● Typecheck clean. Now tests.");
    expect(reply?.textContent).toContain(
      "● Baseline green. Now I'll read both files.",
    );
    expect(reply?.textContent).not.toContain("Ran 1 shell command");
    expect(reply?.textContent).not.toContain("Read 1 file");
  });

  it("records spoken chat turns through the same session log path", async () => {
    installChatFetch("I heard the voice question.");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.91 }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.waz-header-mic")!;
    await act(async () => {
      mic.click();
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    const messages = commandDriver().sessionMessages;
    expect(messages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Wasif:Who is Mia?",
      "Waz:I heard the voice question.",
    ]);
  });

  it("blocks spoken chat with the exact Wasif-only refusal when the voice gate fails", async () => {
    installChatFetch("This should not be called.");
    __setVoiceCheckVerifierForTests(async () => ({
      passed: false,
      message: "Sorry, I only talk to Wasif",
      score: 0.2,
    }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.waz-header-mic")!;

    await act(async () => {
      mic.click();
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector(".waz-header-reply-error")?.textContent).toBe(
      "Sorry, I only talk to Wasif",
    );
    expect(commandDriver().sessionMessages).toHaveLength(0);
    expect(speakCalls).toContain("Sorry, I only talk to Wasif");
  });

  it("ignores passive background speech that is not addressed to Waz", async () => {
    installChatFetch("This should not be called.");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.9 }));
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();

    await act(async () => {
      recognitions[0]?.emitResult("show me the email");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(commandDriver().sessionMessages).toHaveLength(0);
  });

  it("dispatches passive speech only after Waz is addressed and the voice gate passes", async () => {
    installChatFetch("I heard the passive command.");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.9 }));
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();

    await act(async () => {
      recognitions[0]?.emitSpeechStart();
      recognitions[0]?.emitResult("Hey Waz, who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(commandDriver().sessionMessages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Wasif:who is Mia?",
      "Waz:I heard the passive command.",
    ]);
  });
});

function installChatFetch(content: string) {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        auditId: "audit-test",
        model: "test-model",
        content,
        latencyMs: 1,
        timestamp: "2026-05-16T00:00:00.000Z",
        sessionId: "session-test",
        userMessageId: "user-test",
        assistantMessageId: "assistant-test",
        memoryUsed: 1,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
}

class FakeRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null = null;
  onerror: (() => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  start() {}
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  emitResult(transcript: string) {
    this.onresult?.({ results: [[{ transcript }]] });
    this.onend?.();
  }
  emitSpeechStart() {
    this.onspeechstart?.();
  }
}

function installFakeSpeechRecognition(onCreate: (rec: FakeRecognition) => void) {
  (window as unknown as { SpeechRecognition: new () => FakeRecognition }).SpeechRecognition =
    class extends FakeRecognition {
      constructor() {
        super();
        onCreate(this);
      }
    };
}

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

  it("speaks the wakeup greeting on the first user gesture and at most once across remounts", () => {
    renderHeader(makeGreeting());
    // Browser autoplay policy gates audio behind a gesture; nothing
    // should play until the user interacts.
    expect(speakCalls.length).toBe(0);
    act(() => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(speakCalls.length).toBe(1);
    act(() => root.unmount());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    renderHeader(makeGreeting());
    act(() => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(speakCalls.length).toBe(1);
  });

  it("does not speak when greeting.shouldSpeak is false", () => {
    const g = makeGreeting();
    g.shouldSpeak = false;
    renderHeader(g);
    act(() => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(speakCalls.length).toBe(0);
  });

  it("does not surface a manual sound action when autoplay is blocked", () => {
    renderHeader(makeGreeting("Tap test."));
    const action = container.querySelector<HTMLButtonElement>(
      "button.waz-header-sound-action",
    );
    expect(action).toBeNull();
  });
});
