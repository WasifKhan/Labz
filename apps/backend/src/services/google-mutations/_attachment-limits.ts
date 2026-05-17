/**
 * Capacity / rate-limit constants for the ADR-0030 attachment-stage
 * service. Extracted from `attachment-stage.ts` per the locked
 * decomposition plan.
 *
 * Operators MAY tighten the caps via wrapper services; loosening at
 * runtime requires an ADR.
 */

// §1 — per-file and per-message caps.
export const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024; // 25 MB per-message total
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

// §4 — per-session and global caps + TTL.
export const MAX_HANDLES_PER_SESSION = 25;
export const MAX_GLOBAL_BYTES = 100 * 1024 * 1024;
export const HARD_TTL_MS = 15 * 60_000; // 15 minutes

// §3.1 — staging rate-limit floor.
export const RATE_WINDOW_SHORT_MS = 60_000;
export const RATE_WINDOW_LONG_MS = 24 * 60 * 60_000;
export const RATE_MAX_SHORT = 30; // 30 per rolling 60s
export const RATE_MAX_LONG = 200; // 200 per rolling 24h

// Public error codes (stable, machine-readable per §5 / §3.1).
export type StageFailureCode =
  | "mime-blocked"
  | "oversize"
  | "capacity"
  | "handle-expired"
  | "attachments_not_authorized";

export const ATTACHMENT_STAGE_LIMITS = {
  maxFileBytes: MAX_FILE_BYTES,
  maxMessageBytes: MAX_MESSAGE_BYTES,
  maxAttachmentsPerMessage: MAX_ATTACHMENTS_PER_MESSAGE,
  maxHandlesPerSession: MAX_HANDLES_PER_SESSION,
  maxGlobalBytes: MAX_GLOBAL_BYTES,
  hardTtlMs: HARD_TTL_MS,
} as const;
