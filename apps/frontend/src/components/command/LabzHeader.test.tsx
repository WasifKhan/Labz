// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { WakeupGreeting } from "../../lib/util";
import { resetSessionId } from "../../lib/util";
import { __setVoiceCheckVerifierForTests } from "../../lib/voice/check";
import { __resetStartupVoiceForTests } from "../../lib/voice/startup";
import { emitVoiceStatus } from "../../lib/voice/status";
import type { LabzState } from "../presence";
import { FocusProvider } from "../focus/context";
import { CommandProvider, useCommand } from "./context";
import { LabzHeader, __resetWakeupForTests } from "./LabzHeader";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Smoke tests for the persistent Labz header.
 *
 * Three properties matter here:
 *   1. It mounts inside FocusProvider + CommandProvider without
 *      throwing.
 *   2. It does NOT carry the retired helper copy ("Speak to Labz",
 *      "Ask Labz anything", "Press Enter to send", "Audio").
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
  window.localStorage.clear();
  resetSessionId();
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
  resetSessionId();
  window.localStorage.clear();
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

function renderHeader(greeting?: WakeupGreeting | null, state: LabzState = "idle") {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>
          <LabzHeader
            state={state}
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
function makeGreeting(message: string = "Hey Labeeb."): WakeupGreeting {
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

describe("LabzHeader", () => {
  it("renders the command input and a send button", () => {
    renderHeader();
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.labz-header-input",
    );
    expect(input).not.toBeNull();
    expect(input?.getAttribute("aria-label")).toBe("Command input");
    const send = container.querySelector<HTMLButtonElement>(
      "button.labz-header-send",
    );
    expect(send).not.toBeNull();
    expect(send?.getAttribute("aria-label")).toBe("Send command");
  });

  it("does not render retired onboarding/helper copy", () => {
    renderHeader();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Speak to Labz/i);
    expect(text).not.toMatch(/Ask Labz anything/i);
    expect(text).not.toMatch(/Press Enter to send/i);
    expect(text).not.toMatch(/^Audio$/i);
    expect(text).not.toMatch(/audit-logged via/i);
    // And the input must not carry placeholder helper copy.
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.labz-header-input",
    );
    expect(input?.placeholder ?? "").toBe("");
  });

  it("disables the send button when the input is empty", () => {
    renderHeader();
    const send = container.querySelector<HTMLButtonElement>(
      "button.labz-header-send",
    );
    expect(send?.disabled).toBe(true);
  });

  it("does not render a 'Back to Labz' affordance — Labz is the header", () => {
    renderHeader();
    expect(container.textContent ?? "").not.toMatch(/Back to Labz/i);
    expect(container.querySelector(".focus-panel-close")).toBeNull();
  });

  it("records typed chat turns in the current-session log", async () => {
    installChatFetch("Mia is in your diary-backed context.");
    renderHeader();
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.labz-header-input",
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
      "Labeeb:Who is Mia?",
      "Labz:Mia is in your diary-backed context.",
    ]);
  });

  it("does not resume a stale persisted chat session after refresh", async () => {
    const bodies: unknown[] = [];
    window.localStorage.setItem(
      "labz.chat.sessionId",
      "stale-session-from-last-load",
    );
    installChatFetch("Fresh Labz instance.", (body) => bodies.push(body));
    renderHeader();
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.labz-header-input",
    )!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setter.call(input, "fresh start?");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(bodies).toEqual([{ prompt: "fresh start?" }]);
    expect(window.localStorage.getItem("labz.chat.sessionId")).toBeNull();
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
      "textarea.labz-header-input",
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

    const reply = container.querySelector(".labz-header-reply-ok");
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
    const mic = container.querySelector<HTMLButtonElement>("button.labz-header-mic")!;
    await act(async () => {
      mic.click();
      expect(recognition?.lang).toBe("en-CA");
      expect(recognition?.interimResults).toBe(true);
      expect(recognition?.maxAlternatives).toBe(5);
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    const messages = commandDriver().sessionMessages;
    expect(messages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Labeeb:Who is Mia?",
      "Labz:I heard the voice question.",
    ]);
  });

  it("waits for the final recognition result before dispatching spoken chat", async () => {
    installChatFetch("Mia is in your diary-backed context.");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.91 }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.labz-header-mic")!;

    await act(async () => {
      mic.click();
      recognition?.emitInterim("Who is");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(commandDriver().sessionMessages).toHaveLength(0);

    await act(async () => {
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(commandDriver().sessionMessages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Labeeb:Who is Mia?",
      "Labz:Mia is in your diary-backed context.",
    ]);
  });

  it("uses the highest-confidence speech alternative", async () => {
    installChatFetch("Mia is in your diary-backed context.");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.91 }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.labz-header-mic")!;

    await act(async () => {
      mic.click();
      recognition?.emitAlternatives([
        { transcript: "Who is yeh?", confidence: 0.2 },
        { transcript: "Who is Mia?", confidence: 0.93 },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(commandDriver().sessionMessages[0]?.content).toBe("Who is Mia?");
  });

  it("blocks spoken chat with the exact Labeeb-only refusal when the voice gate fails", async () => {
    installChatFetch("This should not be called.");
    __setVoiceCheckVerifierForTests(async () => ({
      passed: false,
      message: "Sorry, I only talk to Labeeb",
      score: 0.2,
    }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.labz-header-mic")!;

    await act(async () => {
      mic.click();
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector(".labz-header-reply-error")?.textContent).toBe(
      "Sorry, I only talk to Labeeb",
    );
    expect(commandDriver().sessionMessages).toHaveLength(0);
    expect(speakCalls).toContain("Sorry, I only talk to La-beeb");
  });

  it("prepends the 'someone tried to impersonate you' welcomeBack to Labz's next reply after Labeeb returns", async () => {
    installChatFetch("Mia is in your diary-backed context.");
    __setVoiceCheckVerifierForTests(async () => ({
      passed: true,
      score: 0.91,
      welcomeBack: "Thank god you're back. Someone tried to pretend they were you earlier. Anyway —",
    }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.labz-header-mic")!;
    await act(async () => {
      mic.click();
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    const messages = commandDriver().sessionMessages;
    // The welcome-back line is prepended to the assistant message
    // so the user sees it once, then it's dropped.
    const labz = messages.find((m) => m.speaker === "Labz");
    expect(labz?.content).toMatch(/Thank god you're back/);
    expect(labz?.content).toContain("Mia is in your diary-backed context.");
  });

  it("uses the escalated server message verbatim on a failed voice gate", async () => {
    installChatFetch("This should not be called.");
    __setVoiceCheckVerifierForTests(async () => ({
      passed: false,
      message: "Nice try. Still not Labeeb.",
      score: 0.2,
      failedAttempts: 2,
    }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();
    const mic = container.querySelector<HTMLButtonElement>("button.labz-header-mic")!;

    await act(async () => {
      mic.click();
      recognition?.emitResult("Who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector(".labz-header-reply-error")?.textContent).toBe(
      "Nice try. Still not Labeeb.",
    );
    expect(commandDriver().sessionMessages).toHaveLength(0);
    expect(speakCalls).toContain("Nice try. Still not La-beeb.");
  });

  it("ignores passive background speech that is not addressed to Labz", async () => {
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

  it("dispatches passive speech only after Labz is addressed and the voice gate passes", async () => {
    installChatFetch("I heard the passive command.");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.9 }));
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();

    await act(async () => {
      recognitions[0]?.emitSpeechStart();
      recognitions[0]?.emitResult("Hey Labz, who is Mia?");
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(commandDriver().sessionMessages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Labeeb:who is Mia?",
      "Labz:I heard the passive command.",
    ]);
  });
});

function installChatFetch(
  content: string,
  onBody?: (body: unknown) => void,
) {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (onBody && typeof init?.body === "string") {
      onBody(JSON.parse(init.body) as unknown);
    }
    return new Response(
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
    );
  }) as typeof fetch;
}

class FakeRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  phrases?: Array<{ phrase: string; boost?: number }>;
  onresult:
    | ((
        ev: {
          results: ArrayLike<
            ArrayLike<{ transcript: string; confidence?: number }> & {
              isFinal?: boolean;
            }
          >;
        },
      ) => void)
    | null = null;
  onerror: ((ev?: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  startCount = 0;
  stopCount = 0;
  abortCount = 0;
  start() {
    this.startCount += 1;
  }
  stop() {
    this.stopCount += 1;
    this.onend?.();
  }
  abort() {
    this.abortCount += 1;
    this.onend?.();
  }
  emitResult(transcript: string) {
    const result = [{ transcript, confidence: 0.9 }] as ArrayLike<{
      transcript: string;
      confidence?: number;
    }> & { isFinal?: boolean };
    result.isFinal = true;
    this.onresult?.({ results: [result] });
    this.onend?.();
  }
  emitInterim(transcript: string) {
    const result = [{ transcript, confidence: 0.5 }] as ArrayLike<{
      transcript: string;
      confidence?: number;
    }> & { isFinal?: boolean };
    result.isFinal = false;
    this.onresult?.({ results: [result] });
  }
  emitAlternatives(
    alternatives: Array<{ transcript: string; confidence?: number }>,
  ) {
    const result = alternatives as ArrayLike<{
      transcript: string;
      confidence?: number;
    }> & { isFinal?: boolean };
    result.isFinal = true;
    this.onresult?.({ results: [result] });
    this.onend?.();
  }
  emitError(error?: string) {
    this.onerror?.({ error });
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

describe("LabzHeader — wakeup greeting", () => {
  it("renders a wakeup greeting when one is supplied", () => {
    renderHeader(makeGreeting("Morning, Labeeb. I've got the dashboard warmed up."));
    const greetingEl = container.querySelector<HTMLParagraphElement>(
      "[data-testid='labz-wakeup-greeting']",
    );
    expect(greetingEl).not.toBeNull();
    expect(greetingEl?.textContent ?? "").toMatch(/Labeeb/);
    expect(
      greetingEl?.classList.contains("labz-header-reply-greeting"),
    ).toBe(true);
  });

  it("renders nothing while the greeting is still null (loading)", () => {
    renderHeader(null);
    expect(
      container.querySelector("[data-testid='labz-wakeup-greeting']"),
    ).toBeNull();
  });

  it("clears the greeting when the user starts typing", () => {
    renderHeader(makeGreeting());
    const input = container.querySelector<HTMLTextAreaElement>(
      "textarea.labz-header-input",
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
      container.querySelector("[data-testid='labz-wakeup-greeting']"),
    ).toBeNull();
  });

  it("does not flicker when the parent updates the greeting prop", () => {
    renderHeader(makeGreeting("First."));
    // Parent re-renders with a different greeting object. The header
    // must keep showing the first one — it's a one-shot wakeup line.
    renderHeader(makeGreeting("Second."));
    const greetingEl = container.querySelector(
      "[data-testid='labz-wakeup-greeting']",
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

  it("hides the enable-voice action until autoplay is observed as blocked", () => {
    renderHeader(makeGreeting("Tap test."));
    const action = container.querySelector<HTMLButtonElement>(
      "button.labz-header-sound-action",
    );
    expect(action).toBeNull();
  });

  it("surfaces a 'Tap to enable Labz voice' button when the voice status reports autoplay-required", () => {
    renderHeader(makeGreeting("Tap test."));
    act(() => {
      emitVoiceStatus({ reason: "autoplay-required", adapterId: "server-tts" });
    });
    const action = container.querySelector<HTMLButtonElement>(
      "button.labz-header-sound-action",
    );
    expect(action).not.toBeNull();
    expect(action?.getAttribute("aria-label")).toBe("Enable Labz voice");
    expect(action?.textContent ?? "").toMatch(/Tap to enable Labz voice/);
  });

  it("hides the enable-voice action again once voice-ready fires", () => {
    renderHeader(makeGreeting("Tap test."));
    act(() => {
      emitVoiceStatus({ reason: "autoplay-required", adapterId: "server-tts" });
    });
    expect(
      container.querySelector("button.labz-header-sound-action"),
    ).not.toBeNull();
    act(() => {
      emitVoiceStatus({ reason: "voice-ready", adapterId: "server-tts" });
    });
    expect(
      container.querySelector("button.labz-header-sound-action"),
    ).toBeNull();
  });
});

describe("LabzHeader — push-to-talk (spacebar)", () => {
  it("starts mic listening on global keydown(Space) and dispatches on keyup", async () => {
    installChatFetch("ack from labz");
    __setVoiceCheckVerifierForTests(async () => ({ passed: true, score: 0.9 }));
    let recognition: FakeRecognition | null = null;
    installFakeSpeechRecognition((rec) => {
      recognition = rec;
    });
    renderHeader();

    // Dispatch a global keydown — not from inside the input.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      // Recognizer is created synchronously by onMicClick.
      await Promise.resolve();
    });
    expect(recognition).not.toBeNull();

    // Header should reflect talk-mode.
    const header = container.querySelector(".labz-header");
    expect(header?.classList.contains("ptt-active")).toBe(true);
    const input = container.querySelector<HTMLTextAreaElement>("textarea.labz-header-input")!;
    expect(input.disabled).toBe(true);
    expect(input.classList.contains("talk-mode")).toBe(true);

    // Release — the recognizer finalizes with a transcript and dispatches.
    await act(async () => {
      recognition?.emitResult("ping labz with spacebar");
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // After release the input is no longer in talk-mode.
    const headerAfter = container.querySelector(".labz-header");
    expect(headerAfter?.classList.contains("ptt-active")).toBe(false);
    const inputAfter = container.querySelector<HTMLTextAreaElement>("textarea.labz-header-input")!;
    expect(inputAfter.classList.contains("talk-mode")).toBe(false);

    const messages = commandDriver().sessionMessages;
    expect(messages.map((m) => `${m.speaker}:${m.content}`)).toEqual([
      "Labeeb:ping labz with spacebar",
      "Labz:ack from labz",
    ]);
  });

  it("does not trigger push-to-talk when spacebar is typed inside the textarea", async () => {
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();
    const passiveCount = recognitions.length;
    const input = container.querySelector<HTMLTextAreaElement>("textarea.labz-header-input")!;
    // Focus the textarea so the event target is the editable.
    input.focus();
    const event = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      expect(input.dispatchEvent(event)).toBe(true);
      await Promise.resolve();
    });
    const header = container.querySelector(".labz-header");
    expect(header?.classList.contains("ptt-active")).toBe(false);
    expect(recognitions).toHaveLength(passiveCount);
  });

  it("does not start duplicate recognition sessions for repeated space keydown", async () => {
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();
    const passiveCount = recognitions.length;

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          code: "Space",
          repeat: true,
          bubbles: true,
        }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
    });

    expect(recognitions).toHaveLength(passiveCount + 1);
    expect(recognitions[recognitions.length - 1]?.startCount).toBe(1);
  });

  it("stops listening even when space is released immediately after keydown", async () => {
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
    });

    const activeRecognition = recognitions[recognitions.length - 1]!;
    expect(activeRecognition.stopCount).toBe(1);
    expect(container.querySelector(".labz-header")?.classList.contains("ptt-active")).toBe(
      false,
    );
  });

  it("can start push-to-talk while Labz is speaking", async () => {
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader(null, "speaking");
    const passiveCount = recognitions.length;

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
    });

    expect(recognitions).toHaveLength(passiveCount + 1);
    expect(container.querySelector(".labz-header")?.classList.contains("ptt-active")).toBe(
      true,
    );
  });

  it("stops listening when the window blurs before keyup is delivered", async () => {
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
    });
    const activeRecognition = recognitions[recognitions.length - 1]!;
    expect(container.querySelector(".labz-header")?.classList.contains("ptt-active")).toBe(
      true,
    );

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await Promise.resolve();
    });

    expect(activeRecognition.stopCount).toBe(1);
    expect(container.querySelector(".labz-header")?.classList.contains("ptt-active")).toBe(
      false,
    );
  });

  it("cleans up the global push-to-talk listener on unmount", async () => {
    const recognitions: FakeRecognition[] = [];
    installFakeSpeechRecognition((rec) => {
      recognitions.push(rec);
    });
    renderHeader();
    const beforeUnmount = recognitions.length;
    act(() => root.unmount());

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
    });

    expect(recognitions).toHaveLength(beforeUnmount);
  });

  it("resets to non-listening and surfaces a mic permission error when startup fails", async () => {
    installFakeSpeechRecognition((rec) => {
      rec.start = () => {
        throw new Error("blocked");
      };
    });
    renderHeader();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      );
      await Promise.resolve();
    });

    expect(container.querySelector(".labz-header")?.classList.contains("ptt-active")).toBe(
      false,
    );
    expect(container.querySelector(".labz-header-reply-error")?.textContent).toMatch(
      /microphone/i,
    );
  });
});
