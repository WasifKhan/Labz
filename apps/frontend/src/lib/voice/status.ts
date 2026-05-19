export type VoiceStatusReason =
  | "app-permission-granted"
  | "app-permission-pending"
  | "browser-permission-blocked"
  | "autoplay-required"
  | "audio-engine-not-initialized"
  | "voice-provider-failure"
  | "voice-playback-failure"
  | "voice-ready"
  | "voice-started";

export interface VoiceStatusEvent {
  readonly reason: VoiceStatusReason;
  readonly adapterId?: string;
  readonly detail?: Record<string, string | number | boolean>;
}

type Listener = (event: VoiceStatusEvent) => void;

const listeners = new Set<Listener>();

export function subscribeVoiceStatus(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitVoiceStatus(event: VoiceStatusEvent): void {
  logVoiceStatus(event);
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Listener failures must not break voice playback.
    }
  }
}

function logVoiceStatus(event: VoiceStatusEvent): void {
  const payload = {
    adapterId: event.adapterId,
    ...(event.detail ?? {}),
  };
  if (
    event.reason === "autoplay-required" ||
    event.reason === "browser-permission-blocked" ||
    event.reason === "audio-engine-not-initialized" ||
    event.reason === "voice-provider-failure" ||
    event.reason === "voice-playback-failure"
  ) {
    console.warn(`[labz:voice] ${event.reason}`, payload);
    return;
  }
  console.info(`[labz:voice] ${event.reason}`, payload);
}

export function classifyPlayError(error: unknown): VoiceStatusReason {
  const name =
    typeof error === "object" && error && "name" in error
      ? String((error as { name?: unknown }).name)
      : "";
  if (name === "NotAllowedError") return "autoplay-required";
  if (name === "NotSupportedError" || name === "SecurityError") {
    return "browser-permission-blocked";
  }
  return "voice-playback-failure";
}
