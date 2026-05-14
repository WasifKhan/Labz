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
import { speak, voiceAvailable } from "../../lib/voice";
import { WazPresence, type WazState } from "../WazPresence";
import { useFocus } from "../focus/context";
import { useCommand } from "./context";
import { findEntry, makeSelection, parseCommand } from "./parser";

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
}

type Reply =
  | { kind: "none" }
  | { kind: "ok"; text: string }
  | { kind: "error"; message: string };

export function WazHeader({ state, onStateChange, disabled }: WazHeaderProps) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply>({ kind: "none" });
  const [listening, setListening] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const { focus, setFocus, clearFocus } = useFocus();
  const { getHandlers, getEntries } = useCommand();

  const sttSupported = useMemo(() => Boolean(getRecognitionCtor()), []);
  const ttsSupported = useMemo(() => voiceAvailable(), []);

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

  async function dispatch(rawText: string) {
    const text = rawText.trim();
    if (!text || busy) return;
    const intent = parseCommand(text, focus);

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

    await sendChat(text);
  }

  async function sendChat(text: string) {
    setBusy(true);
    setReply({ kind: "none" });
    onStateChange("thinking");
    try {
      const value: ChatResponse = await api.chat({ prompt: text });
      onStateChange("speaking");
      setReply({ kind: "ok", text: value.content });
      if (ttsSupported) speak(truncate(value.content, 240));
      setInput("");
      scheduleIdle();
      clearReplyLater();
    } catch (e) {
      const { message } = errorMessage(e);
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
            onChange={(e) => setInput(e.target.value)}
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
      <WazHeaderReply reply={reply} state={state} />
    </header>
  );
}

function WazHeaderReply({ reply, state }: { reply: Reply; state: WazState }) {
  if (reply.kind === "error") {
    return (
      <p className="waz-header-reply waz-header-reply-error" role="alert">
        {reply.message}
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
        {reply.text}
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

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1).trimEnd() + "…";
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
