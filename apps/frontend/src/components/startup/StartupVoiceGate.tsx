import type { ReactNode } from "react";

// Voice startup is owned by `LabzHeader` now: it tries to speak the
// personalized wakeup greeting eagerly when the greeting becomes
// available, primes `pendingUnlock` with that audio when autoplay
// blocks, and surfaces a visible "Tap to enable Labz voice" button so
// the user has an explicit recovery path. This wrapper used to fire
// a generic "Hey, I'm here now." validation phrase on mount; that
// utterance was never useful to the user and burned an extra TTS
// fetch, so the wrapper is now a pass-through kept solely as a
// stable mount point.
export function StartupVoiceGate({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
