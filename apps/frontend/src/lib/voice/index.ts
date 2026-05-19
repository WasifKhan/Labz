// Public surface for Labz's voice pipeline.
//
// All callers in the response pipeline (LabzHeader, Focus renderers,
// future modules) import from this file only. The thin functional
// helpers below — `speak`, `cancelSpeech`, `voiceAvailable` — are
// stable across adapter swaps and exist for callsites that don't need
// to reason about the agent directly.
//
// New code that needs the structured speak outcome, the active style
// direction, or the profile itself imports `getVoiceAgent`.

import type { SpeakOptions } from "./adapters/types";
import { getVoiceAgent, type SpokenUtterance } from "./agent";

export { getVoiceAgent, VoiceAgent } from "./agent";
export type { SpokenUtterance } from "./agent";
export {
  LABZ_VOICE_PROFILE,
  LABEEB_ALIGNED_DEFAULT_PROFILE,
  VOICE_PROFILE_PRESETS,
  applyVoiceEnvOverrides,
  resolveVoiceProfileFromEnv,
  styleDirectionFor,
  webSpeechPitchFor,
  webSpeechRateFor,
} from "./profile";
export type { VoiceProfile, VoiceDelivery } from "./profile";
export { prepareForSpeech, stripForSpeech, truncateToProfile } from "./prepare";
export type { VoiceAdapter, SpeakOptions } from "./adapters/types";
export type {
  VoiceValidationOptions,
  VoiceValidationResult,
  VoiceValidationStatus,
} from "./adapters/types";
export { subscribeVoiceStatus } from "./status";
export type { VoiceStatusEvent, VoiceStatusReason } from "./status";
export { validateStartupVoice } from "./startup";
export type { StartupVoiceGateState } from "./startup";

/** Speak a short response in the active Labz voice. Silent no-op when TTS is unavailable. */
export function speak(text: string, opts?: SpeakOptions): SpokenUtterance {
  return getVoiceAgent().speak(text, opts);
}

/** Cancel any in-flight utterance. Silent no-op when TTS is unavailable. */
export function cancelSpeech(): void {
  getVoiceAgent().cancel();
}

/** True when the platform exposes a working TTS adapter. */
export function voiceAvailable(): boolean {
  return getVoiceAgent().isAvailable();
}
