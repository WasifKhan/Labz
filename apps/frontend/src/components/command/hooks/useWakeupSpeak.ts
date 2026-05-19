import { useEffect, useRef } from "react";

import type { WakeupGreeting } from "../../../lib/util";
import { speak } from "../../../lib/voice";
import {
  startupVoiceReady,
  validateStartupVoice,
} from "../../../lib/voice/startup";

// Module-level latch: a single browser session speaks the wakeup
// greeting at most once. React StrictMode double-mounts in dev,
// Vite hot-reloads remount, and the user may navigate back to the
// home page — none of these should produce a fresh utterance.
let wakeupSpoken = false;

/** Test-only: reset the module latch between renders. */
export function __resetWakeupForTests(): void {
  wakeupSpoken = false;
}

/** Read the latch (for the enable-voice button, which marks it spoken). */
export function markWakeupSpoken(): void {
  wakeupSpoken = true;
}

interface UseWakeupSpeakOptions {
  greeting: WakeupGreeting | null | undefined;
  ttsSupported: boolean;
  /**
   * Called once when the greeting first becomes non-null to install
   * it in the header's reply slot. The caller (LabzHeader) is
   * responsible for actually rendering the greeting line.
   */
  onShowGreeting: (text: string) => void;
}

/**
 * Wakeup greeting orchestration.
 *
 * Display + speak the wakeup greeting exactly once when it first
 * becomes non-null. The module-level `wakeupSpoken` latch survives
 * StrictMode double-mount and hot reloads so voice never repeats.
 * The component-level `greetingShownRef` guards against late
 * changes to the prop (the parent may keep updating once data
 * streams in; the wakeup line must stay stable).
 *
 * Browser autoplay policy gates audio playback behind a user
 * gesture. The page-load flow has no prior gesture (OAuth redirect
 * back loses the activation context), so a synchronous speak()
 * here silently rejects. Defer the utterance to the first
 * interaction (pointer / key / touch) so the line is actually
 * heard. The voice-status subscription separately surfaces a
 * "Tap to enable Labz voice" button if autoplay is observed as
 * blocked, giving the user an explicit recovery path.
 */
export function useWakeupSpeak({
  greeting,
  ttsSupported,
  onShowGreeting,
}: UseWakeupSpeakOptions): void {
  const greetingShownRef = useRef(false);
  const onShowGreetingRef = useRef(onShowGreeting);

  useEffect(() => {
    onShowGreetingRef.current = onShowGreeting;
  }, [onShowGreeting]);

  useEffect(() => {
    if (!greeting || greetingShownRef.current) return;
    greetingShownRef.current = true;
    onShowGreetingRef.current(greeting.message);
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
}
