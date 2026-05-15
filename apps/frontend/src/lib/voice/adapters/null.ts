// Null adapter — used when no TTS backend is available (SSR, headless
// tests without a fake, environments where speech is intentionally
// disabled). Every method is a no-op; isAvailable returns false so
// callers can short-circuit before formatting.

import type { VoiceProfile } from "../profile";

import type { SpeakOptions, VoiceAdapter } from "./types";

export class NullVoiceAdapter implements VoiceAdapter {
  readonly id = "null";
  isAvailable(): boolean {
    return false;
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  speak(_text: string, _profile: VoiceProfile, _opts?: SpeakOptions): void {
    // No-op.
  }
  cancel(): void {
    // No-op.
  }
}
