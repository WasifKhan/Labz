import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { ChatResponse } from "@waz/contracts";

import { api, errorMessage } from "../../lib/api";
import { displayClaudeBulletsOnly } from "../../lib/claudeOutput";
import { type WakeupGreeting } from "../../lib/greeting";
import { readSessionId, writeSessionId } from "../../lib/sessionId";
import { speak, subscribeVoiceStatus, voiceAvailable } from "../../lib/voice";
import { WazPresence, type WazState } from "../WazPresence";
import { useFocus } from "../focus/context";
import { useCommand } from "./context";
import { findEntry, makeSelection, parseCommand } from "./parser";

// Module-level latch: a single browser session speaks the wakeup
// greeting at most once. React StrictMode double-mounts in dev,
// Vite hot-reloads remount, and the user may navigate back to the
// home page — none of these should produce a fresh utterance.
let wakeupSpoken = false;

/** Test-only: reset the module latch between renders. */
export function __resetWakeupForTests(): void {
  wakeupSpoken = false;
}

/**
 * Persistent Waz command header.
 *
 * Lives at the top of the central column and is always visible. The
 * focus body renders below it; opening, sending, applying, etc. all
 * happen through the same input the user is already in.
 *
 * Three input modes share one parser:
 *   - Typed text via the textarea (Enter to send).
 *   - Voice via Web Speech API (mic button) — falls back to silence
 *     when unavailable.
 *   - Programmatic — same code path through `dispatch()` so any
 *     entry point gets the same routing.
 */
export interface WazHeaderProps {
  state: WazState;
  onStateChange: (next: WazState) => void;
  /** Disable inputs (used when the backend is known-down). */
  disabled?: boolean;
  /**
   * Pre-computed wakeup greeting. Null while the parent is still
   * collecting app-state data (and within its time cap). The header
   * displays + speaks it exactly once when it first becomes non-null;
   * subsequent changes are ignored — the greeting must not flicker
   * as data streams in.
   */
  greeting?: WakeupGreeting | null;
}

type Reply =
  | { kind: "none" }
  | { kind: "greeting"; text: string }
  | { kind: "ok"; text: string }
  | { kind: "error"; message: string };

export function WazHeader({
  state,
  onStateChange,
  disabled,
  greeting,
}: WazHeaderProps) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply>({ kind: "none" });
  const [listening, setListening] = useState(false);
  const [soundActionNeeded, setSoundActionNeeded] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const greetingShownRef = useRef(false);
  const lastSpokenTextRef = useRef<string | null>(null);

  const { focus, setFocus, clearFocus } = useFocus();
  const {
    getHandlers,
    getEntries,
    getActiveContext,
    appendSessionMessage,
    updateSessionMessage,
  } = useCommand();

  const sttSupported = useMemo(() => Boolean(getRecognitionCtor()), []);
  const ttsSupported = useMemo(() => voiceAvailable(), []);

  useEffect(
    () =>
      subscribeVoiceStatus((event) => {
        if (event.reason === "autoplay-required") {
          setSoundActionNeeded(true);
          return;
        }
        if (
          event.reason === "voice-ready" ||
          event.reason === "browser-permission-blocked" ||
          event.reason === "audio-engine-not-initialized" ||
          event.reason === "voice-provider-failure" ||
          event.reason === "voice-playback-failure"
        ) {
          setSoundActionNeeded(false);
        }
      }),
    [],
  );

  // Display + speak the wakeup greeting exactly once when it first
  // becomes non-null. The module-level `wakeupSpoken` latch survives
  // StrictMode double-mount and hot reloads so voice never repeats.
  // The component-level `greetingShownRef` guards against late
  // changes to the prop (the parent may keep updating once data
  // streams in; the wakeup line must stay stable).
  useEffect(() => {
    if (!greeting || greetingShownRef.current) return;
    greetingShownRef.current = true;
    setReply({ kind: "greeting", text: greeting.message });
    if (
      greeting.shouldSpeak &&
      ttsSupported &&
      !wakeupSpoken &&
      typeof document !== "undefined" &&
      document.visibilityState !== "hidden"
    ) {
      wakeupSpoken = true;
      lastSpokenTextRef.current = greeting.message;
      speak(greeting.message);
    }
  }, [greeting, ttsSupported]);

  useEffect(() => () => {
    if (settleTimer.current) window.clearTimeout(settleTimer.current);
    recognitionRef.current?.abort?.();
  }, []);

  function scheduleIdle(ms = 4000) {
    if (settleTimer.current) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => onStateChange("idle"), ms);
  }

  function clearReplyLater(ms = 6000) {
    window.setTimeout(() => {
      setReply((prev) => (prev.kind === "ok" ? { kind: "none" } : prev));
    }, ms);
  }

  function onInputChange(value: string) {
    setInput(value);
    // First keystroke ends the wakeup greeting — it's served its
    // purpose. We never auto-time it out; the user dismisses it by
    // engaging with Waz.
    setReply((prev) => (prev.kind === "greeting" ? { kind: "none" } : prev));
  }

  async function dispatch(rawText: string) {
    const text = rawText.trim();
    if (!text || busy) return;
    const active = getActiveContext();
    const intent = parseCommand(text, focus, active);

    if (intent.kind === "noop") return;

    if (intent.kind === "clear") {
      clearFocus();
      setInput("");
      setReply({ kind: "none" });
      return;
    }

    if (intent.kind === "action") {
      const handler = getHandlers()[intent.action];
      if (handler) {
        try {
          await handler();
          setInput("");
          // The renderer is responsible for its own voice utterance
          // on completion (see GmailMessageRenderer / JobRenderer).
        } catch (e) {
          setReply({ kind: "error", message: errorMessage(e).message });
        }
        return;
      }
      // No registered handler → fall through to chat so Waz can
      // explain ("there's no draft to send right now").
    }

    if (intent.kind === "open") {
      const entries = getEntries(intent.focusKind);
      const match =
        findEntry(entries, intent.query) ??
        (entries.length > 0 ? entries[0] : null);
      if (match) {
        setFocus(makeSelection(intent.focusKind, match.id));
        setInput("");
        return;
      }
      // No entries cached → fall through to chat ("I don't see any
      // jobs loaded — try refreshing the rail").
    }

    if (intent.kind === "save_preference") {
      setBusy(true);
      onStateChange("thinking");
      try {
        await api.preferences.set(intent.preference.key, {
          value: intent.preference.value,
          source: "user",
          note: intent.preference.note,
        });
        // If the same utterance is a draft-modify too, chain it
        // through onModify so the visible widget reflects the new
        // preference immediately.
        if (intent.alsoModifyActive && active && "onModify" in active && active.onModify) {
          await active.onModify(intent.hint);
        }
        setReply({ kind: "ok", text: `Saved: ${intent.preference.note}` });
        if (ttsSupported) {
          lastSpokenTextRef.current = "Saved.";
          speak("Saved.");
        }
        setInput("");
        scheduleIdle();
        clearReplyLater();
      } catch (e) {
        setReply({ kind: "error", message: errorMessage(e).message });
        onStateChange("error");
        scheduleIdle(6000);
      } finally {
        setBusy(false);
      }
      return;
    }

    if (intent.kind === "modify_active") {
      // The parser only returns this when the active context exposes
      // onModify; the type guard here keeps TS happy.
      if (active && "onModify" in active && active.onModify) {
        setBusy(true);
        onStateChange("thinking");
        try {
          await active.onModify(intent.hint);
          // Renderer is responsible for the voice utterance and the
          // visible state change. The header just clears the input.
          setInput("");
          setReply({ kind: "none" });
          onStateChange("idle");
        } catch (e) {
          setReply({ kind: "error", message: errorMessage(e).message });
          onStateChange("error");
          scheduleIdle(6000);
        } finally {
          setBusy(false);
        }
        return;
      }
      // Fall through to chat if the descriptor was withdrawn between
      // the parser read and dispatch.
    }

    await sendChat(text);
  }

  async function sendChat(text: string) {
    setBusy(true);
    setReply({ kind: "none" });
    onStateChange("thinking");
    const localUserMessageId = `local-user-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    appendSessionMessage({
      id: localUserMessageId,
      role: "user",
      speaker: "Wasif",
      content: text,
      status: "pending",
    });
    try {
      // Persistent conversation thread (ADR-0021). The session id
      // lives in localStorage so a refresh stays in the same
      // thread; the backend echoes the canonical id back which we
      // re-latch in case a fresh session was minted.
      const value: ChatResponse = await api.chat({
        prompt: text,
        sessionId: readSessionId() ?? undefined,
      });
      if (value.sessionId) writeSessionId(value.sessionId);
      updateSessionMessage(localUserMessageId, { status: "sent" });
      appendSessionMessage({
        id: value.assistantMessageId || `local-waz-${Date.now()}`,
        role: "assistant",
        speaker: "Waz",
        content: value.content,
        status: "sent",
      });
      onStateChange("speaking");
      setReply({ kind: "ok", text: value.content });
      // The Voice Agent prepares the spoken form (strips markdown,
      // truncates to the profile's max utterance length). The text
      // shown on screen is the unmodified response.
      if (ttsSupported) {
        lastSpokenTextRef.current = value.content;
        speak(value.content);
      }
      setInput("");
      scheduleIdle();
      clearReplyLater();
    } catch (e) {
      const { message } = errorMessage(e);
      updateSessionMessage(localUserMessageId, { status: "error" });
      appendSessionMessage({
        id: `local-waz-error-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "assistant",
        speaker: "Waz",
        content: message,
        status: "error",
      });
      setReply({ kind: "error", message });
      onStateChange("error");
      scheduleIdle(6000);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void dispatch(input);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter submits, Shift+Enter inserts a newline.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void dispatch(input);
    }
  }

  function onMicClick() {
    const Ctor = getRecognitionCtor();
    if (!Ctor) return;
    if (listening) {
      recognitionRef.current?.stop?.();
      return;
    }
    try {
      const rec = new Ctor() as SpeechRecognitionInstance;
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript ?? "";
        if (transcript) void dispatch(transcript);
      };
      rec.onerror = () => {
        setListening(false);
        onStateChange("idle");
      };
      rec.onend = () => {
        setListening(false);
        // If still in 'listening' state, fall back to idle.
        onStateChange("idle");
      };
      recognitionRef.current = rec;
      setListening(true);
      onStateChange("listening");
      rec.start();
    } catch {
      setListening(false);
      onStateChange("idle");
    }
  }

  function onEnableSound() {
    const text = lastSpokenTextRef.current;
    setSoundActionNeeded(false);
    if (text) speak(text, { interrupt: true });
  }

  return (
    <header className="waz-header" aria-label="Waz command bar">
      <div className="waz-header-row">
        <div className="waz-header-orb" aria-hidden="true">
          <WazPresence state={state} size={56} />
        </div>
        <form
          className="waz-header-form"
          onSubmit={onSubmit}
          aria-label="Command Waz"
        >
          <textarea
            className="waz-header-input"
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            disabled={busy || disabled}
            aria-label="Command input"
            spellCheck={false}
            autoComplete="off"
          />
          {sttSupported ? (
            <button
              type="button"
              className={`waz-header-mic${listening ? " listening" : ""}`}
              onClick={onMicClick}
              disabled={busy || disabled}
              aria-pressed={listening}
              aria-label={listening ? "Stop listening" : "Voice input"}
              title={listening ? "Stop listening" : "Voice input"}
            >
              <MicGlyph />
            </button>
          ) : null}
          <button
            type="submit"
            className="waz-header-send"
            disabled={busy || disabled || input.trim().length === 0}
            aria-busy={busy}
            aria-label="Send command"
          >
            <SendGlyph />
          </button>
        </form>
      </div>
      <WazHeaderReply
        reply={reply}
        state={state}
        soundActionNeeded={soundActionNeeded}
        onEnableSound={onEnableSound}
      />
    </header>
  );
}

function WazHeaderReply({
  reply,
  state,
  soundActionNeeded,
  onEnableSound,
}: {
  reply: Reply;
  state: WazState;
  soundActionNeeded: boolean;
  onEnableSound: () => void;
}) {
  if (soundActionNeeded) {
    return (
      <button
        type="button"
        className="waz-header-sound-action"
        onClick={onEnableSound}
      >
        Enable sound
      </button>
    );
  }
  if (reply.kind === "error") {
    return (
      <p className="waz-header-reply waz-header-reply-error" role="alert">
        {reply.message}
      </p>
    );
  }
  if (reply.kind === "greeting") {
    // Wakeup greeting. Same slot as a chat reply so it never adds a
    // new vertical row (root CLAUDE.md §13). aria-live polite so a
    // screen reader announces it without preempting other content.
    return (
      <p
        className="waz-header-reply waz-header-reply-greeting"
        role="status"
        aria-live="polite"
        data-testid="waz-wakeup-greeting"
      >
        {reply.text}
      </p>
    );
  }
  if (reply.kind === "ok") {
    return (
      <p
        className="waz-header-reply waz-header-reply-ok"
        role="status"
        aria-live="polite"
      >
        {displayClaudeBulletsOnly(reply.text)}
      </p>
    );
  }
  // Subtle state hint when working; nothing when idle.
  if (state === "thinking" || state === "listening") {
    return (
      <p className="waz-header-reply waz-header-reply-muted" aria-live="polite">
        <span className="waz-header-dot" aria-hidden="true" />
        {state === "thinking" ? "thinking…" : "listening…"}
      </p>
    );
  }
  return null;
}

// ---- Web Speech API typing (browser-only) -----------------------------

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop?: () => void;
  abort?: () => void;
}

interface SpeechRecognitionCtor {
  new (): SpeechRecognitionInstance;
}

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// ---- Glyphs -----------------------------------------------------------

function MicGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
      />
    </svg>
  );
}

function SendGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M3 20l18-8L3 4l3 8-3 8Zm4-7 7-1-7-1V8l11 4-11 4v-3Z" />
    </svg>
  );
}
