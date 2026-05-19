// Server TTS adapter — neural TTS via the Labz backend (ADR-0020).
//
// The browser POSTs the prepared utterance + the active profile's
// style prompt to `POST /api/voice/speak`; the backend forwards to
// OpenAI TTS and streams the audio back. We play the response via
// a single managed `HTMLAudioElement`.
//
// Hard rules:
//   - The OPENAI_API_KEY never leaves the backend. The browser only
//     ever talks to the Labz backend.
//   - Post-startup speech is best-effort: failures never throw into
//     chat or renderer actions. Startup validation is stricter and
//     returns a structured failure so the app can block on recovery.
//   - The audio object URL is revoked when playback ends so the
//     blob doesn't leak across utterances.

import { styleDirectionFor, type VoiceProfile } from "../profile";
import { applyPronunciationHintsForSpeech } from "../pronunciation";
import { classifyPlayError, emitVoiceStatus } from "../status";

import type {
  SpeakOptions,
  VoiceAdapter,
  VoiceValidationOptions,
  VoiceValidationResult,
} from "./types";

function readEnv(key: string): string | undefined {
  try {
    const meta = (import.meta as unknown as {
      env?: Record<string, string | undefined>;
    }).env;
    return meta?.[key];
  } catch {
    return undefined;
  }
}

function resolveBackendBase(): string {
  // Default: same-origin. In dev / containerized setups the frontend
  // hits the backend via `VITE_BACKEND_URL`; in production both ship
  // on the same host.
  const raw = readEnv("VITE_BACKEND_URL")?.trim();
  if (!raw) return "";
  // In local Compose, Vite runs inside the frontend container and can
  // proxy to `backend:4000`, but the host browser cannot resolve that
  // Docker service name. Match `lib/api.ts`: keep browser requests
  // same-origin so the Vite proxy handles `/api/*`.
  if (raw === "http://backend:4000") return "";
  return raw.replace(/\/+$/, "");
}

function resolveAdapterMode(): "server" | "web-speech" | "auto" {
  const raw = readEnv("VITE_VOICE_ADAPTER")?.trim().toLowerCase();
  if (raw === "server" || raw === "web-speech") return raw;
  return "auto";
}

export class ServerTtsAdapter implements VoiceAdapter {
  readonly id = "server-tts";
  private readonly base: string = resolveBackendBase();
  private readonly mode = resolveAdapterMode();
  private current: HTMLAudioElement | null = null;
  private pendingUnlock: PendingAudio | null = null;

  isAvailable(): boolean {
    // Disabled when the operator forces Web Speech.
    if (this.mode === "web-speech") return false;
    if (typeof window === "undefined") return false;
    if (typeof fetch !== "function") return false;
    if (typeof Audio === "undefined") return false;
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return false;
    }
    return true;
  }

  speak(text: string, profile: VoiceProfile, opts: SpeakOptions = {}): void {
    if (!this.isAvailable()) {
      emitVoiceStatus({
        reason: "audio-engine-not-initialized",
        adapterId: this.id,
        detail: { stage: "availability" },
      });
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    if (opts.interrupt) this.cancel();
    // Fire-and-forget — voice never blocks the response pipeline.
    void this.synthesizeAndPlay(trimmed, profile).catch(() => {
      emitVoiceStatus({
        reason: "voice-provider-failure",
        adapterId: this.id,
        detail: { stage: "request" },
      });
      // Silent. The agent treats a no-throw failed speak as
      // best-effort; surfacing TTS errors to the user is noise.
    });
  }

  cancel(): void {
    const a = this.current;
    this.current = null;
    this.clearPendingUnlock();
    if (!a) return;
    try {
      a.pause();
      a.removeAttribute("src");
      a.load();
    } catch {
      // Silent — voice never throws.
    }
  }

  async validate(
    text: string,
    profile: VoiceProfile,
    opts: VoiceValidationOptions = {},
  ): Promise<VoiceValidationResult> {
    if (!this.isAvailable()) {
      return this.result("no-adapter", { stage: "availability" });
    }
    const trimmed = text.trim();
    if (!trimmed) return this.result("unknown-failure", { stage: "empty-text" });

    try {
      if (opts.userInitiated && this.pendingUnlock) {
        return await this.playPreparedAudio(this.pendingUnlock, "startup-unlock");
      }
      const prepared = await this.fetchAudio(trimmed, profile);
      if (!prepared) return this.result("provider-failure", { stage: "request" });
      return await this.playPreparedAudio(prepared, "startup-validation");
    } catch {
      emitVoiceStatus({
        reason: "voice-provider-failure",
        adapterId: this.id,
        detail: { stage: "startup-validation" },
      });
      return this.result("provider-failure", { stage: "startup-validation" });
    }
  }

  private async synthesizeAndPlay(text: string, profile: VoiceProfile): Promise<void> {
    emitVoiceStatus({
      reason: "voice-started",
      adapterId: this.id,
      detail: { stage: "request", textChars: text.length },
    });
    const prepared = await this.fetchAudio(text, profile);
    if (!prepared) return;
    await this.playPreparedAudio(prepared, "playback");
  }

  private async fetchAudio(
    text: string,
    profile: VoiceProfile,
  ): Promise<PendingAudio | null> {
    const url = `${this.base}/api/voice/speak`;
    const body = JSON.stringify({
      text: applyPronunciationHintsForSpeech(text),
      instructions: styleDirectionFor(profile),
      profileId: profile.id,
    });
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      credentials: "include",
    });
    if (!res.ok) {
      // 503 (no key), 502 (upstream failure), 4xx (bad input) all
      // degrade silently at the text-response layer.
      emitVoiceStatus({
        reason: "voice-provider-failure",
        adapterId: this.id,
        detail: { stage: "response", status: res.status },
      });
      return null;
    }
    const blob = await res.blob();
    if (blob.size === 0) {
      emitVoiceStatus({
        reason: "voice-provider-failure",
        adapterId: this.id,
        detail: { stage: "empty-audio" },
      });
      return null;
    }
    const objectUrl = URL.createObjectURL(blob);
    const audio = new Audio(objectUrl);
    audio.preload = "auto";
    audio.volume = clamp(profile.delivery.volume, 0, 1);
    return { audio, objectUrl };
  }

  private async playPreparedAudio(
    prepared: PendingAudio,
    stage: string,
  ): Promise<VoiceValidationResult> {
    const { audio, objectUrl } = prepared;
    this.current = audio;
    const cleanup = () => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        /* noop */
      }
      if (this.current === audio) this.current = null;
      if (this.pendingUnlock === prepared) this.pendingUnlock = null;
    };
    audio.addEventListener("ended", cleanup, { once: true });
    audio.addEventListener("error", cleanup, { once: true });
    try {
      // play() returns a promise that rejects when autoplay is
      // blocked. Voice playback requires a user gesture on most
      // browsers; the first response after a click satisfies that.
      await audio.play();
      emitVoiceStatus({
        reason: "voice-ready",
        adapterId: this.id,
        detail: { stage },
      });
      return this.result("ready", { stage });
    } catch (e) {
      const reason = classifyPlayError(e);
      emitVoiceStatus({ reason, adapterId: this.id, detail: { stage } });
      if (reason === "autoplay-required") {
        this.pendingUnlock = prepared;
        return this.result("audio-blocked", { stage });
      }
      cleanup();
      if (reason === "browser-permission-blocked") {
        return this.result("permission-needed", { stage });
      }
      return this.result("playback-failure", { stage });
    }
  }

  private clearPendingUnlock(): void {
    const pending = this.pendingUnlock;
    this.pendingUnlock = null;
    if (!pending) return;
    try {
      URL.revokeObjectURL(pending.objectUrl);
    } catch {
      /* noop */
    }
  }

  private result(
    status: VoiceValidationResult["status"],
    detail?: Record<string, string | number | boolean>,
  ): VoiceValidationResult {
    return { status, adapterId: this.id, detail };
  }
}

interface PendingAudio {
  readonly audio: HTMLAudioElement;
  readonly objectUrl: string;
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return (lo + hi) / 2;
  return Math.min(hi, Math.max(lo, n));
}
