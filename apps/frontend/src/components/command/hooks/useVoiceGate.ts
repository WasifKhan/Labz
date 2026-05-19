import { useCallback, useRef } from "react";

import { speak } from "../../../lib/voice";
import { VOICE_DENIAL_MESSAGE } from "../../../lib/voice/check";
import type { LabzState } from "../../presence";

interface UseVoiceGateOptions {
  ttsSupported: boolean;
  onStateChange: (next: LabzState) => void;
  /** Posts an error reply into the header's reply slot. */
  setErrorReply: (message: string) => void;
  /** Schedules a return to idle state after the denial settles. */
  scheduleIdle: (ms?: number) => void;
}

export interface UseVoiceGateApi {
  /**
   * Pull the one-shot welcomeBack line emitted by the backend after
   * Labeeb returns past failed unauthorized attempts. Returns null if
   * no welcomeBack is pending. The line is dropped after the read so
   * it never repeats.
   */
  consumePendingWelcomeBack: () => string | null;
  /** Latch the welcomeBack line for the next Labz reply. */
  setPendingWelcomeBack: (line: string) => void;
  /** Render the verbatim refusal copy and bring the orb back to idle. */
  respondWithVoiceGateDenial: (message?: string) => void;
}

/**
 * Voice-gate response orchestration.
 *
 * The 10-step escalation ladder + tail-pool refusal copy lives on the
 * backend (`apps/backend/src/services/voice.ts`); this hook simply
 * surfaces whatever message the server returned verbatim and stitches
 * the one-shot welcomeBack prepend onto the next Labz reply.
 *
 * The in-process counter on `OpenAiVoiceService` resets server-side
 * when the welcomeBack is emitted — this hook only needs to consume
 * the line once on the next dispatch and then drop it.
 */
export function useVoiceGate({
  ttsSupported,
  onStateChange,
  setErrorReply,
  scheduleIdle,
}: UseVoiceGateOptions): UseVoiceGateApi {
  /**
   * One-shot "someone tried to impersonate you" prepend emitted by
   * the backend the first time Labeeb passes the voice gate after a
   * run of failed unauthorized attempts. We hold it here until the
   * next chat reply lands, then prepend it to the reply text and
   * clear it. Survives only for the next dispatch — if Labeeb sends
   * a non-chat intent (open, save_preference, etc.) the welcome-back
   * still piggybacks on whatever Labz next says.
   */
  const pendingWelcomeBackRef = useRef<string | null>(null);

  const consumePendingWelcomeBack = useCallback((): string | null => {
    const value = pendingWelcomeBackRef.current;
    pendingWelcomeBackRef.current = null;
    return value;
  }, []);

  const setPendingWelcomeBack = useCallback((line: string) => {
    pendingWelcomeBackRef.current = line;
  }, []);

  const respondWithVoiceGateDenial = useCallback(
    (message?: string) => {
      const text = message?.trim() || VOICE_DENIAL_MESSAGE;
      setErrorReply(text);
      onStateChange("speaking");
      if (ttsSupported) speak(text, { interrupt: true });
      scheduleIdle(6000);
    },
    [ttsSupported, onStateChange, setErrorReply, scheduleIdle],
  );

  return {
    consumePendingWelcomeBack,
    setPendingWelcomeBack,
    respondWithVoiceGateDenial,
  };
}
