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

export type VoiceValidationStatus =
  | "ready"
  | "permission-needed"
  | "audio-blocked"
  | "provider-failure"
  | "playback-failure"
  | "no-adapter"
  | "unknown-failure";

export interface VoiceValidationResult {
  readonly status: VoiceValidationStatus;
  readonly adapterId: string;
  readonly detail?: Record<string, string | number | boolean>;
}

export interface VoiceValidationOptions {
  /** True when called directly from a user click/tap/key activation. */
  userInitiated?: boolean;
}

export interface VoiceAdapter {
  /** Stable id — used in logs and to identify the active backend. */
  readonly id: string;
  /** True when this adapter can speak right now. */
  isAvailable(): boolean;
  /** Speak the prepared utterance. Must never throw. */
  speak(text: string, profile: VoiceProfile, opts?: SpeakOptions): void;
  /** Validate the practical playback path when startup depends on voice. */
  validate?(
    text: string,
    profile: VoiceProfile,
    opts?: VoiceValidationOptions,
  ): Promise<VoiceValidationResult>;
  /** Cancel anything currently being spoken. Must never throw. */
  cancel(): void;
}
