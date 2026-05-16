// Voice Agent — owns voice-related response decisions for Waz.
//
// Responsibilities:
//   - Hold the active VoiceProfile (the Waz vocal character).
//   - Prepare text for speech without changing semantic meaning.
//   - Route to the active VoiceAdapter (Web Speech today; server-side
//     TTS via a future adapter).
//   - Fall back silently when no adapter is available — the rest of
//     the response pipeline must never block on voice.
//
// The agent is provider-agnostic: callers depend on this module only,
// never on a specific adapter. Adding a new TTS provider is one new
// adapter + one line in `selectAdapter`.
//
// Pipeline contract:
//   Waz's *text* response is the canonical answer. The Voice Agent
//   only decides *how* (and whether) that answer is spoken. It must
//   never invent, edit, or substitute information from the response —
//   only strip non-spoken formatting and truncate within the profile's
//   max utterance length.

import { NullVoiceAdapter } from "./adapters/null";
import { ServerTtsAdapter } from "./adapters/serverTts";
import type { SpeakOptions, VoiceAdapter } from "./adapters/types";
import { WebSpeechAdapter } from "./adapters/webSpeech";
import { prepareForSpeech } from "./prepare";
import {
  resolveVoiceProfileFromEnv,
  styleDirectionFor,
  type VoiceProfile,
} from "./profile";
import { appPermissionState } from "../localPermissions";
import { emitVoiceStatus } from "./status";

/** Outcome of a speak attempt — useful for tests and audit. */
export type SpokenUtterance =
  | { spoken: true; text: string; adapterId: string }
  | { spoken: false; reason: "empty" | "no-adapter" };

export class VoiceAgent {
  constructor(
    private readonly profile: VoiceProfile,
    private readonly adapter: VoiceAdapter,
  ) {}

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
      adapterId: this.adapter.id,
    });
    if (!this.adapter.isAvailable()) return { spoken: false, reason: "no-adapter" };
    // Defense in depth: adapters are contractually no-throw, but voice
    // is never allowed to break the response pipeline. A faulty adapter
    // degrades to "no-adapter" so the caller's text response still wins.
    try {
      this.adapter.speak(prepared, this.profile, opts);
    } catch {
      return { spoken: false, reason: "no-adapter" };
    }
    return { spoken: true, text: prepared, adapterId: this.adapter.id };
  }

  cancel(): void {
    try {
      this.adapter.cancel();
    } catch {
      // Same posture as speak() — voice never throws into the pipeline.
    }
  }

  isAvailable(): boolean {
    return this.adapter.isAvailable();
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
    return this.adapter.id;
  }
}

function selectAdapter(): VoiceAdapter {
  // ADR-0020: prefer the server-side neural-TTS adapter (OpenAI TTS
  // via /api/voice/speak). It carries the profile's style prompt
  // verbatim and produces the chill / young-adult delivery Web
  // Speech can't. If the server adapter reports unavailable (no
  // window, no fetch, operator forced web-speech), fall back to
  // Web Speech; finally the null adapter for SSR / non-browser.
  const server = new ServerTtsAdapter();
  if (server.isAvailable()) return server;
  const web = new WebSpeechAdapter();
  if (web.isAvailable()) return web;
  return new NullVoiceAdapter();
}

let _singleton: VoiceAgent | null = null;

/**
 * Get the process-wide Voice Agent. Lazily constructs on first use so
 * SSR / non-browser environments don't probe `window` at import time.
 */
export function getVoiceAgent(): VoiceAgent {
  if (!_singleton) {
    _singleton = new VoiceAgent(resolveVoiceProfileFromEnv(), selectAdapter());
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
