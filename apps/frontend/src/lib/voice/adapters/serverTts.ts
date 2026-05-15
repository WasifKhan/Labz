// Server TTS adapter — placeholder.
//
// Today Waz speaks via the browser's Web Speech API. A higher-quality,
// consistent voice would route through the backend: a typed contract
// in @waz/contracts (`POST /api/voice/speak` → audio stream), an
// integration spec under docs/integrations/, and an ADR pinning the
// provider. None of that exists yet, so this adapter intentionally
// reports unavailable and is not wired into selectAdapter().
//
// The class is checked in so the architecture's shape is visible:
// when a server-side provider is approved, the work is to fill this
// file, add the contract, and add it to selectAdapter() — no other
// consumer of the Voice Agent has to change.

import type { VoiceProfile } from "../profile";

import type { SpeakOptions, VoiceAdapter } from "./types";

export class ServerTtsAdapter implements VoiceAdapter {
  readonly id = "server-tts";
  isAvailable(): boolean {
    // Disabled until a server-side TTS contract + ADR exist.
    return false;
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  speak(_text: string, _profile: VoiceProfile, _opts?: SpeakOptions): void {
    // Intentionally empty. See file header.
  }
  cancel(): void {
    // Intentionally empty.
  }
}
