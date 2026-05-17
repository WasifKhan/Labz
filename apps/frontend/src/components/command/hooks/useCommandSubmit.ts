import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { ChatResponse } from "@waz/contracts";

import type { FocusSelection } from "../../focus/types";
import { useFocus } from "../../focus/context";
import { useCommand } from "../context";
import { findEntry, makeSelection, parseCommand } from "../parser";
import { api, errorMessage } from "../../../lib/api";
import { readSessionId, writeSessionId } from "../../../lib/util";
import { speak } from "../../../lib/voice";
import type { WazState } from "../../presence";

export type Reply =
  | { kind: "none" }
  | { kind: "greeting"; text: string }
  | { kind: "ok"; text: string }
  | { kind: "error"; message: string };

interface UseCommandSubmitOptions {
  ttsSupported: boolean;
  onStateChange: (next: WazState) => void;
  /** Maps a FocusCard from the chat router onto a FocusSelection. */
  focusCardToSelection: (
    card: NonNullable<ChatResponse["focus"]>,
  ) => FocusSelection | null;
  /** Pulls + clears the welcomeBack one-shot. */
  consumePendingWelcomeBack: () => string | null;
}

export interface UseCommandSubmitApi {
  input: string;
  setInput: (value: string) => void;
  busy: boolean;
  reply: Reply;
  setReply: (reply: Reply) => void;
  setErrorReply: (message: string) => void;
  onInputChange: (value: string) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Programmatic entry point. Used by voice paths. */
  dispatch: (rawText: string) => Promise<void>;
  scheduleIdle: (ms?: number) => void;
}

/**
 * Command submission state machine.
 *
 * Owns the parser → dispatch → chat-or-handler decision tree, the
 * busy/reply UI state, and the settle timer that returns the orb to
 * idle after a reply settles. Voice paths share this `dispatch` so
 * typed and spoken input take the same route.
 */
export function useCommandSubmit({
  ttsSupported,
  onStateChange,
  focusCardToSelection,
  consumePendingWelcomeBack,
}: UseCommandSubmitOptions): UseCommandSubmitApi {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply>({ kind: "none" });
  const settleTimer = useRef<number | null>(null);

  const { focus, setFocus, clearFocus } = useFocus();
  const {
    getHandlers,
    getEntries,
    getActiveContext,
    appendSessionMessage,
    updateSessionMessage,
  } = useCommand();

  useEffect(
    () => () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current);
    },
    [],
  );

  const scheduleIdle = useCallback(
    (ms: number = 4000) => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(
        () => onStateChange("idle"),
        ms,
      );
    },
    [onStateChange],
  );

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

  const setErrorReply = useCallback((message: string) => {
    setReply({ kind: "error", message });
  }, []);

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
      const welcomeBack = consumePendingWelcomeBack();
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
        if (
          intent.alsoModifyActive &&
          active &&
          "onModify" in active &&
          active.onModify
        ) {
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

  return {
    input,
    setInput,
    busy,
    reply,
    setReply,
    setErrorReply,
    onInputChange,
    onSubmit,
    onKeyDown,
    dispatch,
    scheduleIdle,
  };
}
