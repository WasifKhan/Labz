import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatResponse, FocusCard } from "@labz/contracts";

import type { FocusSelection } from "../focus/types";

import {
  displayClaudeBulletsOnly,
  type WakeupGreeting,
} from "../../lib/util";
import { cancelSpeech, voiceAvailable } from "../../lib/voice";
import {
  resetVoiceWakeSession,
  verifyVoiceBeforeCommand,
} from "../../lib/voice/check";
import { passiveVoiceCandidate } from "../../lib/voice/passive";
import { validateStartupVoice } from "../../lib/voice/startup";
import { subscribeVoiceStatus } from "../../lib/voice/status";
import { LabzPresence, type LabzState } from "../presence";
import {
  usePushToTalk,
  useCommandSubmit,
  useVoiceGate,
  useWakeupSpeak,
  markWakeupSpoken,
  __resetWakeupForTests,
  type Reply,
} from "./hooks";

// Re-export so tests can still reach it via the existing import path.
export { __resetWakeupForTests };

/**
 * Persistent Labz command header.
 *
 * Lives at the top of the central column and is always visible. The
 * focus body renders below it; opening, sending, drafting, etc. all
 * happen through the same input the user is already in.
 *
 * Three input modes share one parser:
 *   - Typed text via the textarea (Enter to send).
 *   - Voice via Web Speech API (mic button) — falls back to silence
 *     when unavailable.
 *   - Programmatic — same code path through `dispatch()` so any
 *     entry point gets the same routing.
 */
export interface LabzHeaderProps {
  state: LabzState;
  onStateChange: (next: LabzState) => void;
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

export function LabzHeader({
  state,
  onStateChange,
  disabled,
  greeting,
}: LabzHeaderProps) {
  const [listening, setListening] = useState(false);
  const [voiceBlocked, setVoiceBlocked] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const passiveRecognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const passiveRestartTimer = useRef<number | null>(null);
  const busyRef = useRef(false);
  const disabledRef = useRef(Boolean(disabled));
  const listeningRef = useRef(false);
  const stateRef = useRef<LabzState>(state);

  const sttSupported = useMemo(() => Boolean(getRecognitionCtor()), []);
  const ttsSupported = useMemo(() => voiceAvailable(), []);

  // Forward refs so the two hooks can reference each other without a
  // circular declaration. `voiceGate` calls into `submit.setReply` /
  // `submit.scheduleIdle` only when a denial actually fires, and
  // `submit` calls `voiceGate.consumePendingWelcomeBack` only inside
  // `sendChat` — both fire after both hooks have initialised.
  const submitRef = useRef<ReturnType<typeof useCommandSubmit> | null>(null);
  const voiceGateRef = useRef<ReturnType<typeof useVoiceGate> | null>(null);

  const voiceGate = useVoiceGate({
    ttsSupported,
    onStateChange,
    setErrorReply: (message) =>
      submitRef.current?.setReply({ kind: "error", message }),
    scheduleIdle: (ms) => submitRef.current?.scheduleIdle(ms),
  });
  voiceGateRef.current = voiceGate;

  const submit = useCommandSubmit({
    ttsSupported,
    onStateChange,
    focusCardToSelection,
    consumePendingWelcomeBack: () =>
      voiceGateRef.current?.consumePendingWelcomeBack() ?? null,
  });
  submitRef.current = submit;

  useWakeupSpeak({
    greeting,
    ttsSupported,
    onShowGreeting: (text) => submit.setReply({ kind: "greeting", text }),
  });

  useEffect(() => {
    resetVoiceWakeSession();
  }, []);

  useEffect(() => {
    busyRef.current = submit.busy;
  }, [submit.busy]);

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
  // denials surface a visible "Tap to enable Labz voice" affordance so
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

  useEffect(() => () => {
    if (passiveRestartTimer.current) {
      window.clearTimeout(passiveRestartTimer.current);
    }
    recognitionRef.current?.abort?.();
    passiveRecognitionRef.current?.abort?.();
  }, []);

  const pushToTalk = usePushToTalk({
    enabled: sttSupported && !disabled,
    blocked: submit.busy || disabled,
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
              voiceGate.respondWithVoiceGateDenial(gate.message);
              schedulePassive(1_000);
              return;
            }
            if (gate.welcomeBack) {
              voiceGate.setPendingWelcomeBack(gate.welcomeBack);
            }
            void submit.dispatch(candidate.command).finally(() =>
              schedulePassive(1_000),
            );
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
  }, [disabled, sttSupported, submit, voiceGate]);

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
            voiceGate.respondWithVoiceGateDenial(gate.message);
            return;
          }
          if (gate.welcomeBack) {
            voiceGate.setPendingWelcomeBack(gate.welcomeBack);
          }
          void submit.dispatch(transcript);
        });
      };
      rec.onerror = (ev) => {
        handled = true;
        resetListeningState();
        submit.setReply({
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
      submit.setReply({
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
        if (text) markWakeupSpoken();
      }
    } catch {
      // Voice is best-effort. Failures here just leave the button
      // visible so the user can try again.
    }
  }

  const voiceInputActive = listening && !disabled;
  const ptt = pushToTalk && voiceInputActive;

  return (
    <header
      className={`labz-header${ptt ? " ptt-active" : ""}`}
      aria-label="Labz command bar"
    >
      <div className="labz-header-row">
        <div className="labz-header-orb" aria-hidden="true">
          <LabzPresence state={state} size={56} />
        </div>
        <form
          className="labz-header-form"
          onSubmit={submit.onSubmit}
          aria-label="Command Labz"
        >
          <textarea
            className={`labz-header-input${ptt ? " talk-mode" : ""}`}
            value={ptt ? "" : submit.input}
            onChange={(e) => submit.onInputChange(e.target.value)}
            onKeyDown={submit.onKeyDown}
            rows={1}
            disabled={submit.busy || disabled || voiceInputActive}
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
              className={`labz-header-mic${listening ? " listening" : ""}`}
              onClick={onMicClick}
              disabled={submit.busy || disabled}
              aria-pressed={listening}
              aria-label={listening ? "Stop listening" : "Voice input"}
              title={listening ? "Stop listening" : "Voice input"}
            >
              <MicGlyph />
            </button>
          ) : null}
          <button
            type="submit"
            className="labz-header-send"
            disabled={submit.busy || disabled || submit.input.trim().length === 0}
            aria-busy={submit.busy}
            aria-label="Send command"
          >
            <SendGlyph />
          </button>
        </form>
      </div>
      <LabzHeaderReply reply={submit.reply} state={state} />
      {voiceBlocked ? (
        <button
          type="button"
          className="labz-header-sound-action"
          onClick={() => void onEnableVoiceClick()}
          aria-label="Enable Labz voice"
        >
          <SpeakerGlyph />
          <span>Tap to enable Labz voice</span>
        </button>
      ) : null}
    </header>
  );
}

function LabzHeaderReply({
  reply,
  state,
}: {
  reply: Reply;
  state: LabzState;
}) {
  if (reply.kind === "error") {
    return (
      <p className="labz-header-reply labz-header-reply-error" role="alert">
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
        className="labz-header-reply labz-header-reply-greeting"
        role="status"
        aria-live="polite"
        data-testid="labz-wakeup-greeting"
      >
        {reply.text}
      </p>
    );
  }
  if (reply.kind === "ok") {
    return (
      <p
        className="labz-header-reply labz-header-reply-ok"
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
      <p className="labz-header-reply labz-header-reply-muted" aria-live="polite">
        <span className="labz-header-dot" aria-hidden="true" />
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
      { phrase: "Labz", boost: 8 },
      { phrase: "Labeeb", boost: 8 },
      { phrase: "AI Labeeb", boost: 8 },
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
