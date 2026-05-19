// Voice Agent — owns voice-related response decisions for Labz.
//
// Responsibilities:
//   - Hold the active VoiceProfile (the Labz vocal character).
//   - Prepare text for speech without changing semantic meaning.
//   - Route to the active VoiceAdapter.
//   - Validate startup playback before the app treats voice as ready.
//
// The agent is provider-agnostic: callers depend on this module only,
// never on a specific adapter. Adding a new TTS provider is one new
// adapter + one line in `selectAdapter`.
//
// Pipeline contract:
//   Labz's *text* response is the canonical answer. The Voice Agent
//   only decides *how* (and whether) that answer is spoken. It must
//   never invent, edit, or substitute information from the response —
//   only strip non-spoken formatting and truncate within the profile's
//   max utterance length.

import { NullVoiceAdapter } from "./adapters/null";
import { ServerTtsAdapter } from "./adapters/serverTts";
import type {
  SpeakOptions,
  VoiceAdapter,
  VoiceValidationOptions,
  VoiceValidationResult,
} from "./adapters/types";
import { WebSpeechAdapter } from "./adapters/webSpeech";
import { prepareForSpeech } from "./prepare";
import {
  resolveVoiceProfileFromEnv,
  styleDirectionFor,
  type VoiceProfile,
} from "./profile";
import { appPermissionState } from "../util/localPermissions";
import { emitVoiceStatus } from "./status";

/** Outcome of a speak attempt — useful for tests and audit. */
export type SpokenUtterance =
  | { spoken: true; text: string; adapterId: string }
  | { spoken: false; reason: "empty" | "no-adapter" };

export class VoiceAgent {
  constructor(
    private readonly profile: VoiceProfile,
    adapter: VoiceAdapter | VoiceAdapter[],
  ) {
    this.adapters = Array.isArray(adapter) ? adapter : [adapter];
    this.activeAdapter = this.adapters[0] ?? new NullVoiceAdapter();
  }

  private readonly adapters: VoiceAdapter[];
  private activeAdapter: VoiceAdapter;

  /**
   * Speak a response. Returns a structured outcome so callers can log /
   * assert in tests; the agent itself never throws.
   */
  speak(text: string, opts: SpeakOptions = {}): SpokenUtterance {
    const prepared = prepareForSpeech(text, this.profile);
    if (!prepared) return { spoken: false, reason: "empty" };
    const voicePermission = appPermissionState("voice.audio");
    emitVoiceStatus({
      reason:
        voicePermission === "granted"
          ? "app-permission-granted"
          : "app-permission-pending",
      adapterId: this.activeAdapter.id,
    });
    const adapter = this.findAvailableAdapter();
    if (!adapter) return { spoken: false, reason: "no-adapter" };
    this.activeAdapter = adapter;
    // Defense in depth: adapters are contractually no-throw, but voice
    // is never allowed to break the response pipeline. A faulty adapter
    // degrades to "no-adapter" so the caller's text response still wins.
    try {
      adapter.speak(prepared, this.profile, opts);
    } catch {
      return { spoken: false, reason: "no-adapter" };
    }
    return { spoken: true, text: prepared, adapterId: adapter.id };
  }

  cancel(): void {
    try {
      this.activeAdapter.cancel();
    } catch {
      // Same posture as speak() — voice never throws into the pipeline.
    }
  }

  isAvailable(): boolean {
    return this.adapters.some((adapter) => adapter.isAvailable());
  }

  getProfile(): VoiceProfile {
    return this.profile;
  }

  /**
   * Render the profile into a free-text style direction. Today no
   * adapter consumes it (Web Speech has no style-prompt surface); a
   * future server-side neural-TTS adapter will pass this into its
   * style-prompt parameter so the same character notes drive every
   * provider.
   */
  styleDirection(): string {
    return styleDirectionFor(this.profile);
  }

  adapterId(): string {
    return this.activeAdapter.id;
  }

  async validateStartup(
    text: string,
    opts: VoiceValidationOptions = {},
  ): Promise<VoiceValidationResult> {
    const prepared = prepareForSpeech(text, this.profile);
    if (!prepared) {
      return { status: "unknown-failure", adapterId: this.activeAdapter.id };
    }
    const voicePermission = appPermissionState("voice.audio");
    emitVoiceStatus({
      reason:
        voicePermission === "granted"
          ? "app-permission-granted"
          : "app-permission-pending",
      adapterId: this.activeAdapter.id,
    });
    let last: VoiceValidationResult | null = null;
    for (const adapter of this.adapters) {
      if (!adapter.isAvailable()) {
        last = { status: "no-adapter", adapterId: adapter.id };
        continue;
      }
      this.activeAdapter = adapter;
      const result = adapter.validate
        ? await adapter.validate(prepared, this.profile, opts)
        : await validateBySpeaking(adapter, prepared, this.profile, opts);
      if (result.status === "ready") {
        this.activeAdapter = adapter;
        return result;
      }
      last = result;
      if (result.status === "audio-blocked" || result.status === "permission-needed") {
        return result;
      }
      // Provider / playback failures may be adapter-specific. Continue
      // to the next available adapter so Web Speech can serve as the
      // documented fallback when server TTS is down.
    }
    return last ?? { status: "no-adapter", adapterId: this.activeAdapter.id };
  }

  private findAvailableAdapter(): VoiceAdapter | null {
    if (this.activeAdapter.isAvailable()) return this.activeAdapter;
    return this.adapters.find((adapter) => adapter.isAvailable()) ?? null;
  }
}

async function validateBySpeaking(
  adapter: VoiceAdapter,
  text: string,
  profile: VoiceProfile,
  _opts: VoiceValidationOptions,
): Promise<VoiceValidationResult> {
  try {
    adapter.speak(text, profile, { interrupt: true });
    return { status: "ready", adapterId: adapter.id, detail: { stage: "speak" } };
  } catch {
    return {
      status: "playback-failure",
      adapterId: adapter.id,
      detail: { stage: "speak" },
    };
  }
}

function selectAdapters(): VoiceAdapter[] {
  // ADR-0020: prefer the server-side neural-TTS adapter (OpenAI TTS
  // via /api/voice/speak). It carries the profile's style prompt
  // verbatim and produces the chill / young-adult delivery Web
  // Speech can't. If the server adapter reports unavailable (no
  // window, no fetch, operator forced web-speech), fall back to
  // Web Speech; finally the null adapter for SSR / non-browser.
  const server = new ServerTtsAdapter();
  const adapters: VoiceAdapter[] = [];
  if (server.isAvailable()) adapters.push(server);
  const web = new WebSpeechAdapter();
  if (web.isAvailable()) adapters.push(web);
  if (adapters.length === 0) adapters.push(new NullVoiceAdapter());
  return adapters;
}

let _singleton: VoiceAgent | null = null;

/**
 * Get the process-wide Voice Agent. Lazily constructs on first use so
 * SSR / non-browser environments don't probe `window` at import time.
 */
export function getVoiceAgent(): VoiceAgent {
  if (!_singleton) {
    _singleton = new VoiceAgent(resolveVoiceProfileFromEnv(), selectAdapters());
  }
  return _singleton;
}

/** Test-only: reset the singleton between tests. */
export function __resetVoiceAgentForTests(): void {
  _singleton = null;
}

/** Test-only: install a custom agent (e.g., backed by a recording adapter). */
export function __setVoiceAgentForTests(agent: VoiceAgent | null): void {
  _singleton = agent;
}
