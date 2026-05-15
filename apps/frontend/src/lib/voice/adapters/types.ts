// Voice adapter contract.
//
// An adapter is the provider-specific edge: it accepts an already-
// prepared utterance plus the voice profile, and turns it into audible
// speech (or a fetched audio stream, in a future server-side adapter).
//
// The Voice Agent never reaches into provider-specific APIs. New
// adapters slot in by implementing this interface — no other file in
// the agent or the response pipeline should change.

import type { VoiceProfile } from "../profile";

export interface SpeakOptions {
  /** Cancel any in-flight utterance before speaking. */
  interrupt?: boolean;
}

export interface VoiceAdapter {
  /** Stable id — used in logs and to identify the active backend. */
  readonly id: string;
  /** True when this adapter can speak right now. */
  isAvailable(): boolean;
  /** Speak the prepared utterance. Must never throw. */
  speak(text: string, profile: VoiceProfile, opts?: SpeakOptions): void;
  /** Cancel anything currently being spoken. Must never throw. */
  cancel(): void;
}
