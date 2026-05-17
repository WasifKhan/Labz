import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { ChatResponse, FocusCard } from "@waz/contracts";

import type { FocusSelection } from "../focus/types";

import { api, errorMessage } from "../../lib/api";
import { displayClaudeBulletsOnly } from "../../lib/claudeOutput";
import { type WakeupGreeting } from "../../lib/greeting";
import { readSessionId, writeSessionId } from "../../lib/sessionId";
import { cancelSpeech, speak, voiceAvailable } from "../../lib/voice";
import {
  resetVoiceWakeSession,
  verifyVoiceBeforeCommand,
  VOICE_DENIAL_MESSAGE,
} from "../../lib/voice/check";
import { passiveVoiceCandidate } from "../../lib/voice/passive";
import { startupVoiceReady, validateStartupVoice } from "../../lib/voice/startup";
import { subscribeVoiceStatus } from "../../lib/voice/status";
import { WazPresence, type WazState } from "../WazPresence";
import { useFocus } from "../focus/context";
import { useCommand } from "./context";
import { findEntry, makeSelection, parseCommand } from "./parser";
import { usePushToTalk } from "./usePushToTalk";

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
  const [voiceBlocked, setVoiceBlocked] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const passiveRecognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const passiveRestartTimer = useRef<number | null>(null);
  const greetingShownRef = useRef(false);
  const busyRef = useRef(false);
  const disabledRef = useRef(Boolean(disabled));
  const listeningRef = useRef(false);
  const stateRef = useRef<WazState>(state);
  /**
   * One-shot "someone tried to impersonate you" prepend emitted by
   * the backend the first time Wasif passes the voice gate after a
   * run of failed unauthorized attempts. We hold it here until the
   * next chat reply lands, then prepend it to the reply text and
   * clear it. Survives only for the next dispatch — if Wasif sends
   * a non-chat intent (open, save_preference, etc.) the welcome-back
   * still piggybacks on whatever Waz next says.
   */
  const pendingWelcomeBackRef = useRef<string | null>(null);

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

  useEffect(() => {
    resetVoiceWakeSession();
  }, []);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    disabledRef.current = Boolean(disabled);
  }, [disabled]);

  useEffect(() => {
    listeningRef.current = listening;
  }, [listening]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Subscribe to voice status. Autoplay-blocked / browser-permission
  // denials surface a visible "Tap to enable Waz voice" affordance so
  // the user has an explicit recovery flow (root CLAUDE.md voice
  // startup invariant). voice-ready / voice-started clears it.
  useEffect(() => {
    return subscribeVoiceStatus((ev) => {
      if (
        ev.reason === "autoplay-required" ||
        ev.reason === "browser-permission-blocked"
      ) {
        setVoiceBlocked(true);
      } else if (ev.reason === "voice-ready" || ev.reason === "voice-started") {
        setVoiceBlocked(false);
      }
    });
  }, []);

  // Display + speak the wakeup greeting exactly once when it first
  // becomes non-null. The module-level `wakeupSpoken` latch survives
  // StrictMode double-mount and hot reloads so voice never repeats.
  // The component-level `greetingShownRef` guards against late
  // changes to the prop (the parent may keep updating once data
  // streams in; the wakeup line must stay stable).
  //
  // Browser autoplay policy gates audio playback behind a user
  // gesture. The page-load flow has no prior gesture (OAuth redirect
  // back loses the activation context), so a synchronous speak()
  // here silently rejects. Defer the utterance to the first
  // interaction (pointer / key / touch) so the line is actually
  // heard. The voice-status subscription separately surfaces a
  // "Tap to enable Waz voice" button if autoplay is observed as
  // blocked, giving the user an explicit recovery path.
  useEffect(() => {
    if (!greeting || greetingShownRef.current) return;
    greetingShownRef.current = true;
    setReply({ kind: "greeting", text: greeting.message });
    if (
      !greeting.shouldSpeak ||
      !ttsSupported ||
      wakeupSpoken ||
      typeof document === "undefined" ||
      document.visibilityState === "hidden"
    ) {
      return;
    }

    const trySpeak = () => {
      if (wakeupSpoken) return;
      wakeupSpoken = true;
      speak(greeting.message);
    };

    if (startupVoiceReady()) {
      // Audio context is already unlocked (e.g. user previously
      // tapped the enable-voice button, or Safari granted autoplay
      // for the site). Speak the personalized greeting directly —
      // no separate validation phrase is in flight here.
      trySpeak();
      return;
    }

    const onGesture = () => {
      detach();
      if (wakeupSpoken) return;
      wakeupSpoken = true;
      // Route through the validation path so the audio is played
      // inside the user-activation context the browser requires for
      // autoplay. `text` is the actual wakeup line so the user
      // hears the personalized greeting, not a placeholder.
      void validateStartupVoice({
        userInitiated: true,
        text: greeting.message,
      }).catch(() => {
        // Validation rejects silently; the voice-status subscription
        // surfaces the recovery button if autoplay still blocked.
      });
    };
    const detach = () => {
      document.removeEventListener("pointerdown", onGesture);
      document.removeEventListener("keydown", onGesture);
      document.removeEventListener("touchstart", onGesture);
    };
    document.addEventListener("pointerdown", onGesture);
    document.addEventListener("keydown", onGesture);
    document.addEventListener("touchstart", onGesture);

    return () => {
      detach();
    };
  }, [greeting, ttsSupported]);

  useEffect(() => () => {
    if (settleTimer.current) window.clearTimeout(settleTimer.current);
    if (passiveRestartTimer.current) {
      window.clearTimeout(passiveRestartTimer.current);
    }
    recognitionRef.current?.abort?.();
    passiveRecognitionRef.current?.abort?.();
  }, []);

  const pushToTalk = usePushToTalk({
    enabled: sttSupported && !disabled,
    blocked: busy || disabled,
    onStart: startListening,
    onStop: stopListening,
  });

  useEffect(() => {
    if (!sttSupported || disabled) return;
    let disposed = false;

    const stopPassive = () => {
      if (passiveRestartTimer.current) {
        window.clearTimeout(passiveRestartTimer.current);
        passiveRestartTimer.current = null;
      }
      const rec = passiveRecognitionRef.current;
      passiveRecognitionRef.current = null;
      rec?.abort?.();
    };

    const schedulePassive = (delayMs = 500) => {
      if (disposed || passiveRestartTimer.current) return;
      passiveRestartTimer.current = window.setTimeout(() => {
        passiveRestartTimer.current = null;
        startPassive();
      }, delayMs);
    };

    const startPassive = () => {
      if (disposed || passiveRecognitionRef.current) return;
      if (
        recognitionRef.current ||
        busyRef.current ||
        stateRef.current === "speaking"
      ) {
        schedulePassive(1_000);
        return;
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      const Ctor = getRecognitionCtor();
      if (!Ctor) return;
      try {
        const rec = new Ctor() as SpeechRecognitionInstance;
        let voiceCheck: Promise<Awaited<ReturnType<typeof verifyVoiceBeforeCommand>>> | null =
          null;
        configureRecognition(rec, { continuous: true, interimResults: true });
        rec.onspeechstart = () => {
          voiceCheck ??= verifyVoiceBeforeCommand();
        };
        rec.onresult = (ev) => {
          const transcript = transcriptFromRecognition(ev, {
            includeInterim: false,
          }).transcript;
          const candidate = passiveVoiceCandidate(transcript);
          if (!candidate.accepted) return;
          if (
            busyRef.current ||
            disabledRef.current ||
            stateRef.current === "speaking"
          ) {
            return;
          }
          rec.stop?.();
          void (voiceCheck ?? verifyVoiceBeforeCommand()).then((gate) => {
            if (disposed) return;
            if (!gate.passed) {
              respondWithVoiceGateDenial(gate.message);
              schedulePassive(1_000);
              return;
            }
            if (gate.welcomeBack) {
              pendingWelcomeBackRef.current = gate.welcomeBack;
            }
            void dispatch(candidate.command).finally(() => schedulePassive(1_000));
          });
        };
        rec.onerror = () => {
          passiveRecognitionRef.current = null;
          schedulePassive(2_000);
        };
        rec.onend = () => {
          if (passiveRecognitionRef.current === rec) {
            passiveRecognitionRef.current = null;
          }
          schedulePassive(800);
        };
        passiveRecognitionRef.current = rec;
        rec.start();
      } catch {
        passiveRecognitionRef.current = null;
        schedulePassive(2_000);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        stopPassive();
      } else {
        schedulePassive(200);
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    startPassive();

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      stopPassive();
    };
  }, [disabled, sttSupported]);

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
      // Live conversation thread. The backend persists the rows as
      // episodic memory, but the frontend latches the id only for
      // this app instance; refresh/reopen starts a fresh visible
      // session unless a deliberate history surface is opened.
      const value: ChatResponse = await api.chat({
        prompt: text,
        sessionId: readSessionId() ?? undefined,
      });
      if (value.sessionId) writeSessionId(value.sessionId);
      updateSessionMessage(localUserMessageId, { status: "sent" });
      // One-shot welcome-back prepend after Wasif returns past failed
      // unauthorized attempts. The line is dropped after a single
      // use so it never repeats.
      const welcomeBack = pendingWelcomeBackRef.current;
      pendingWelcomeBackRef.current = null;
      const replyText = welcomeBack
        ? `${welcomeBack} ${value.content}`
        : value.content;
      appendSessionMessage({
        id: value.assistantMessageId || `local-waz-${Date.now()}`,
        role: "assistant",
        speaker: "Waz",
        content: replyText,
        status: "sent",
      });
      // Two-pass chat router (backend) may have produced a Focus
      // Panel side-effect — pre-filled Gmail compose, upcoming
      // calendar events, or memory search hits. Dispatch the
      // selection so the central widget renders it.
      if (value.focus) {
        const selection = focusCardToSelection(value.focus);
        if (selection) setFocus(selection);
      }
      onStateChange("speaking");
      setReply({ kind: "ok", text: replyText });
      // The Voice Agent prepares the spoken form (strips markdown,
      // truncates to the profile's max utterance length). The text
      // shown on screen is the unmodified response.
      if (ttsSupported) {
        speak(replyText);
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

  const resetListeningState = useCallback(() => {
    recognitionRef.current = null;
    listeningRef.current = false;
    setListening(false);
    if (stateRef.current === "listening") {
      onStateChange("idle");
    }
  }, [onStateChange]);

  function startListening(): boolean {
    const Ctor = getRecognitionCtor();
    if (!Ctor) return false;
    if (recognitionRef.current) return true;
    if (busyRef.current || disabledRef.current) {
      return false;
    }
    try {
      cancelSpeech();
      passiveRecognitionRef.current?.abort?.();
      passiveRecognitionRef.current = null;
      const rec = new Ctor() as SpeechRecognitionInstance;
      let voiceCheck: Promise<Awaited<ReturnType<typeof verifyVoiceBeforeCommand>>> | null =
        null;
      const transcriptBuffer = createTranscriptBuffer();
      let handled = false;
      configureRecognition(rec, { continuous: false, interimResults: true });
      rec.onspeechstart = () => {
        voiceCheck ??= verifyVoiceBeforeCommand();
      };
      rec.onresult = (ev) => {
        transcriptBuffer.push(ev);
      };
      const finishRecognition = () => {
        if (handled) return;
        handled = true;
        const transcript = transcriptBuffer.read();
        if (!transcript) return;
        void (voiceCheck ?? verifyVoiceBeforeCommand()).then((gate) => {
          if (!gate.passed) {
            respondWithVoiceGateDenial(gate.message);
            return;
          }
          if (gate.welcomeBack) {
            pendingWelcomeBackRef.current = gate.welcomeBack;
          }
          void dispatch(transcript);
        });
      };
      rec.onerror = (ev) => {
        handled = true;
        resetListeningState();
        setReply({
          kind: "error",
          message: microphoneErrorMessage(ev?.error),
        });
      };
      rec.onend = () => {
        if (recognitionRef.current === rec) {
          resetListeningState();
        }
        finishRecognition();
      };
      recognitionRef.current = rec;
      rec.start();
      listeningRef.current = true;
      setListening(true);
      onStateChange("listening");
      return true;
    } catch {
      resetListeningState();
      setReply({
        kind: "error",
        message: microphoneErrorMessage(),
      });
      return false;
    }
  }

  function stopListening() {
    const rec = recognitionRef.current;
    if (!rec) {
      resetListeningState();
      onStateChange("idle");
      return;
    }
    resetListeningState();
    onStateChange("idle");
    try {
      rec.stop?.();
    } catch {
      rec.abort?.();
    }
  }

  function onMicClick() {
    if (listeningRef.current || recognitionRef.current) {
      stopListening();
      return;
    }
    startListening();
  }

  async function onEnableVoiceClick() {
    // Run validation inside the user-activation context. The
    // adapter fetches the greeting audio (or replays a pre-fetched
    // pendingUnlock blob) and calls .play() while the gesture is
    // still active, which unlocks the browser's audio channel and
    // plays the personalized line in one tap. Any subsequent
    // `speak()` call then plays normally.
    try {
      const text = greeting?.message;
      const result = await validateStartupVoice({
        userInitiated: true,
        text,
      });
      if (result.status === "ready") {
        setVoiceBlocked(false);
        if (text) wakeupSpoken = true;
      }
    } catch {
      // Voice is best-effort. Failures here just leave the button
      // visible so the user can try again.
    }
  }

  function respondWithVoiceGateDenial(message?: string) {
    const text = message?.trim() || VOICE_DENIAL_MESSAGE;
    setReply({ kind: "error", message: text });
    onStateChange("speaking");
    if (ttsSupported) speak(text, { interrupt: true });
    scheduleIdle(6000);
  }

  const voiceInputActive = listening && !disabled;
  const ptt = pushToTalk && voiceInputActive;

  return (
    <header
      className={`waz-header${ptt ? " ptt-active" : ""}`}
      aria-label="Waz command bar"
    >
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
            className={`waz-header-input${ptt ? " talk-mode" : ""}`}
            value={ptt ? "" : input}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            disabled={busy || disabled || voiceInputActive}
            aria-label={
              ptt
                ? "Listening — release space to send"
                : voiceInputActive
                  ? "Listening"
                  : "Command input"
            }
            placeholder={
              ptt
                ? "Listening… release space to send"
                : voiceInputActive
                  ? "Listening…"
                  : undefined
            }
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
      {voiceBlocked ? (
        <button
          type="button"
          className="waz-header-sound-action"
          onClick={() => void onEnableVoiceClick()}
          aria-label="Enable Waz voice"
        >
          <SpeakerGlyph />
          <span>Tap to enable Waz voice</span>
        </button>
      ) : null}
    </header>
  );
}

function WazHeaderReply({
  reply,
  state,
}: {
  reply: Reply;
  state: WazState;
}) {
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

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike
  extends ArrayLike<SpeechRecognitionAlternativeLike> {
  isFinal?: boolean;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
  resultIndex?: number;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous?: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  phrases?: Array<{ phrase: string; boost?: number }>;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev?: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onspeechstart?: (() => void) | null;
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

function configureRecognition(
  rec: SpeechRecognitionInstance,
  opts: { continuous: boolean; interimResults: boolean },
): void {
  rec.lang = "en-CA";
  rec.continuous = opts.continuous;
  rec.interimResults = opts.interimResults;
  rec.maxAlternatives = 5;
  try {
    rec.phrases = [
      { phrase: "Waz", boost: 8 },
      { phrase: "Wasif", boost: 8 },
      { phrase: "AI Wasif", boost: 8 },
      { phrase: "Mia", boost: 6 },
    ];
  } catch {
    // Contextual biasing is experimental and absent in many browsers.
  }
}

function createTranscriptBuffer(): {
  push: (ev: SpeechRecognitionEventLike) => void;
  read: () => string;
} {
  let bestFinal = "";
  let bestAny = "";
  return {
    push(ev) {
      const withInterim = transcriptFromRecognition(ev, {
        includeInterim: true,
      });
      const finalOnly = transcriptFromRecognition(ev, {
        includeInterim: false,
      });
      if (finalOnly.transcript.length >= bestFinal.length) {
        bestFinal = finalOnly.transcript;
      }
      if (withInterim.transcript.length >= bestAny.length) {
        bestAny = withInterim.transcript;
      }
    },
    read() {
      return (bestFinal || bestAny).trim();
    },
  };
}

function transcriptFromRecognition(
  ev: SpeechRecognitionEventLike,
  opts: { includeInterim: boolean },
): { transcript: string; hasFinal: boolean } {
  const finalParts: string[] = [];
  const interimParts: string[] = [];
  let hasFinal = false;
  for (let i = 0; i < ev.results.length; i += 1) {
    const result = ev.results[i];
    const transcript = bestTranscript(result);
    if (!transcript) continue;
    if (result?.isFinal === false) {
      if (opts.includeInterim) interimParts.push(transcript);
    } else {
      hasFinal = true;
      finalParts.push(transcript);
    }
  }
  return {
    transcript: [...finalParts, ...interimParts].join(" ").trim(),
    hasFinal,
  };
}

function bestTranscript(
  result: SpeechRecognitionResultLike | undefined,
): string {
  if (!result || result.length === 0) return "";
  let best = "";
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < result.length; i += 1) {
    const alt = result[i];
    if (!alt) continue;
    const transcript = alt.transcript?.trim();
    if (!transcript) continue;
    const confidence =
      typeof alt.confidence === "number" && Number.isFinite(alt.confidence)
        ? alt.confidence
        : 0.5;
    const score = confidence * 10 + Math.min(transcript.length, 80) / 80;
    if (score > bestScore) {
      best = transcript;
      bestScore = score;
    }
  }
  return best;
}

function microphoneErrorMessage(error?: string): string {
  if (error === "not-allowed" || error === "service-not-allowed") {
    const host =
      typeof window === "undefined" ? "this site" : window.location.host || "this site";
    return `Microphone permission is blocked for ${host}. Allow mic access in the browser, then try again.`;
  }
  if (error === "audio-capture") {
    return "No microphone was found. Check the input device, then try voice input again.";
  }
  if (error === "network") {
    return "Voice recognition could not reach the browser speech service. Check the network, then try again.";
  }
  return "Could not start microphone listening. Check browser microphone permission, then try again.";
}

// ---- Chat router → Focus Panel ---------------------------------------

/**
 * Map a FocusCard (emitted by the backend chat router) onto a
 * FocusSelection so the Focus Panel can dispatch its existing
 * renderer. Returns null for unknown / malformed cards so the chat
 * reply still works without a panel update.
 */
export function focusCardToSelection(card: FocusCard): FocusSelection | null {
  switch (card.kind) {
    case "gmail-compose":
      return {
        kind: "gmail-compose",
        id: "new",
        initial: { to: card.to, subject: card.subject, body: card.body },
      };
    case "calendar-upcoming":
      return {
        kind: "calendar-upcoming",
        id: `next-${card.limit}`,
        payload: {
          events: card.events,
          limit: card.limit,
          fetchedAt: card.fetchedAt,
        },
      };
    case "memory-search":
      return {
        kind: "memory-search",
        id: card.query.slice(0, 64),
        payload: {
          query: card.query,
          scope: card.scope,
          hits: card.hits,
        },
      };
    default:
      return null;
  }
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

function SpeakerGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <path
        fill="currentColor"
        d="M3 10v4h4l5 4V6L7 10H3Zm13.5 2A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4Zm-2.5-7.5v2.04A7 7 0 0 1 19 12a7 7 0 0 1-5 6.46v2.04A9 9 0 0 0 21 12a9 9 0 0 0-7-7.5Z"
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
