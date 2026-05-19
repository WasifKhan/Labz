// ---------- Voice / TTS (ADR-0020) ------------------------------------

/**
 * POST /api/voice/speak — synthesize a short utterance via the
 * configured neural-TTS provider (OpenAI under ADR-0020).
 *
 * Response is binary audio (`Content-Type: audio/mpeg` by default,
 * or whatever `format` was requested). The audit-log id and other
 * metadata are returned in response headers:
 *   - `X-Audit-Id`     — audit-log entry id for the call.
 *   - `X-Voice-Model`  — provider model id used.
 *   - `X-Voice-Voice`  — provider voice id used.
 *   - `X-Voice-Format` — audio container ("mp3" | "wav" | "opus" | ...).
 *   - `X-Latency-Ms`   — server-measured end-to-end latency.
 *
 * On missing key or upstream failure the server replies with a
 * standard `ErrorEnvelope` JSON body and the appropriate status
 * (503 / 502 / 4xx). The frontend Voice Agent treats any non-2xx
 * as "no-adapter" and falls back silently to Web Speech.
 */
export interface VoiceSpeakRequest {
  /**
   * The text to speak. Prepared / truncated by the frontend Voice
   * Agent before sending; the backend still enforces a hard cap.
   */
  text: string;
  /**
   * Optional free-text style direction for adapters that accept one
   * (OpenAI `gpt-4o-mini-tts` passes this through as `instructions`).
   * The frontend Voice Agent forwards `VoiceProfile.stylePrompt`.
   */
  instructions?: string;
  /** Override the backend's configured TTS voice id. */
  voice?: string;
  /** Override the backend's configured TTS model id. */
  model?: string;
  /** Override the response audio format. Defaults to "mp3". */
  format?: "mp3" | "wav" | "opus" | "aac" | "flac" | "pcm";
  /**
   * Stable id of the requesting voice profile. Recorded in audit
   * detail so future profile-tuning experiments are queryable.
   */
  profileId?: string;
}

// ---------- Voice similarity gate (ADR-0031) -------------------------

export interface VoiceCheckFeatures {
  /** Browser-measured capture duration. Raw audio never leaves the browser. */
  durationMs: number;
  /** Input sample rate used while deriving the features. */
  sampleRate: number;
  /** 0..1 ratio of analysis windows with a stable voiced pitch. */
  voicedRatio: number;
  /** Mean fundamental frequency over voiced windows. */
  meanPitchHz: number;
  /** Standard deviation of fundamental frequency over voiced windows. */
  pitchStdHz: number;
  /** Mean spectral centroid over the sample. */
  spectralCentroidHz: number;
  /** Mean spectral rolloff point over the sample. */
  spectralRolloffHz: number;
  /** Root-mean-square loudness in dBFS. */
  rmsDb: number;
  /** Mean zero-crossing rate per sample. */
  zeroCrossingRate: number;
}

export interface VoiceCheckRequest {
  /** Minimized acoustic features derived locally from a short mic sample. */
  features: VoiceCheckFeatures;
  /** Voice profile id active in the frontend, e.g. labz.chill-toronto.v1. */
  profileId?: string;
  /**
   * Browser wake/session id for the current Labz wake cycle. When this
   * changes, the backend resets the in-process failed-attempt
   * escalation so the first denial after each wake uses the canonical
   * Labeeb-only line again.
   */
  wakeSessionId?: string;
}

export interface VoiceCheckResponse {
  passed: boolean;
  /** 0..1 similarity score against Labz's active voice profile. */
  score: number;
  threshold: number;
  reason: "passed" | "too-short" | "not-voice" | "low-score" | "invalid";
  auditId: string;
  /**
   * Refusal copy shown when `passed` is false. The first failed
   * attempt always uses the canonical line ("Sorry, I only talk to
   * Labeeb"); subsequent consecutive failures escalate to sharper /
   * funnier copy. The string is server-authored; the frontend
   * displays it verbatim.
   */
  message?: string;
  /**
   * Count of consecutive failed (unauthorized) verifies in the
   * current wake cycle. On a failed response this includes the
   * current failure; on a passed response it reports the failures
   * that happened before the successful verify reset the counter.
   */
  failedAttempts?: number;
  /**
   * One-time "someone tried to impersonate you" line emitted on the
   * first successful verify after one or more failed attempts.
   * Returned only on `passed: true`. The frontend prepends it to
   * Labz's next reply and then drops it; the server clears the
   * failed-attempt counter when this is emitted.
   */
  welcomeBack?: string;
}
