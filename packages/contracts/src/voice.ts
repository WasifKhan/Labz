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

