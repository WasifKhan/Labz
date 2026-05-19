import type { AppConfig } from "../config.js";

import { clampInt, readNumber, readOptional, readString } from "./_env.js";

export type MemoryConfig = AppConfig["memory"];

export function loadMemory(): MemoryConfig {
  const extractionRaw = (readOptional("LABZ_MEMORY_EXTRACTION") ?? "true").toLowerCase();
  return {
    conversationRetentionDays: clampInt(
      readNumber("LABZ_MEMORY_CONVERSATION_RETENTION_DAYS", 365),
      7,
      3650,
    ),
    maxPromptRecords: clampInt(readNumber("LABZ_MEMORY_MAX_PROMPT_RECORDS", 12), 0, 64),
    maxPromptHistoryMessages: clampInt(
      readNumber("LABZ_MEMORY_MAX_PROMPT_HISTORY", 8),
      0,
      64,
    ),
    maxRecordChars: clampInt(readNumber("LABZ_MEMORY_MAX_RECORD_CHARS", 480), 80, 4_000),
    defaultExtractionSalience: clampInt(
      readNumber("LABZ_MEMORY_DEFAULT_SALIENCE", 60),
      0,
      100,
    ),
    maxSessionSummaryChars: clampInt(
      readNumber("LABZ_MEMORY_MAX_SESSION_SUMMARY_CHARS", 1_200),
      200,
      8_000,
    ),
    extractionEnabled: extractionRaw !== "false" && extractionRaw !== "off",
    driveTruthObjectiveFolderId: readOptional("LABZ_DRIVE_TRUTH_OBJECTIVE_FOLDER_ID"),
    driveTruthSubjectiveFolderId: readOptional("LABZ_DRIVE_TRUTH_SUBJECTIVE_FOLDER_ID"),
    driveDiaryFolderId: readOptional("LABZ_DRIVE_DIARY_FOLDER_ID"),
    driveFileByteCap: clampInt(readNumber("LABZ_DRIVE_FILE_BYTE_CAP", 64_000), 1_024, 1_000_000),
    driveMaxFilesPerFolder: clampInt(
      readNumber("LABZ_DRIVE_MAX_FILES_PER_FOLDER", 50),
      1,
      200,
    ),
    embeddings: (() => {
      const enabledRaw = (readOptional("LABZ_MEMORY_EMBEDDINGS") ?? "true").toLowerCase();
      return {
        enabled: enabledRaw !== "false" && enabledRaw !== "off",
        model: readString("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small"),
        dim: clampInt(readNumber("OPENAI_EMBEDDING_DIM", 1536), 8, 8_192),
        batchSize: clampInt(readNumber("LABZ_MEMORY_EMBED_BATCH_SIZE", 16), 1, 128),
        timeoutMs: clampInt(readNumber("OPENAI_EMBEDDING_TIMEOUT_MS", 15_000), 1_000, 120_000),
        cosineWeight: clampInt(
          readNumber("LABZ_MEMORY_RETRIEVE_COSINE_WEIGHT", 50),
          0,
          200,
        ),
      };
    })(),
    scheduler: {
      driveSyncIntervalMinutes: clampInt(
        readNumber("LABZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      driveSyncAtBoot:
        (readOptional("LABZ_MEMORY_DRIVE_SYNC_AT_BOOT") ?? "false").toLowerCase() === "true",
      gmailSyncIntervalMinutes: clampInt(
        readNumber("LABZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      rollupIntervalMinutes: clampInt(
        readNumber("LABZ_MEMORY_ROLLUP_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      sessionSummaryIntervalMinutes: clampInt(
        readNumber("LABZ_MEMORY_SUMMARY_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      embedBackfillIntervalMinutes: clampInt(
        readNumber("LABZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      startupDelayMs: clampInt(
        readNumber("LABZ_MEMORY_SCHEDULER_STARTUP_DELAY_MS", 5_000),
        0,
        600_000,
      ),
    },
    rollup: {
      windowDays: clampInt(readNumber("LABZ_MEMORY_ROLLUP_WINDOW_DAYS", 14), 1, 365),
      minDistinctSessions: clampInt(
        readNumber("LABZ_MEMORY_ROLLUP_MIN_SESSIONS", 3),
        2,
        50,
      ),
      maxMessagesScanned: clampInt(
        readNumber("LABZ_MEMORY_ROLLUP_MAX_MESSAGES", 500),
        10,
        10_000,
      ),
      promotedSalience: clampInt(readNumber("LABZ_MEMORY_ROLLUP_SALIENCE", 55), 0, 100),
      maxPromotedSalience: clampInt(
        readNumber("LABZ_MEMORY_ROLLUP_MAX_SALIENCE", 80),
        0,
        100,
      ),
    },
    summary: {
      refreshEveryMessages: clampInt(
        readNumber("LABZ_MEMORY_SUMMARY_REFRESH_EVERY", 4),
        1,
        100,
      ),
      maxMessagesScanned: clampInt(
        readNumber("LABZ_MEMORY_SUMMARY_MAX_MESSAGES", 24),
        2,
        200,
      ),
    },
  };
}

export function redactMemory(c: MemoryConfig): Record<string, unknown> | null {
  if (!c) return null;
  return {
    conversationRetentionDays: c.conversationRetentionDays,
    maxPromptRecords: c.maxPromptRecords,
    maxPromptHistoryMessages: c.maxPromptHistoryMessages,
    extractionEnabled: c.extractionEnabled,
    driveTruthObjectivePresent: Boolean(c.driveTruthObjectiveFolderId),
    driveTruthSubjectivePresent: Boolean(c.driveTruthSubjectiveFolderId),
    driveDiaryPresent: Boolean(c.driveDiaryFolderId),
    embeddings: c.embeddings
      ? {
          enabled: c.embeddings.enabled,
          model: c.embeddings.model,
          dim: c.embeddings.dim,
          batchSize: c.embeddings.batchSize,
        }
      : null,
    scheduler: c.scheduler
      ? {
          driveSyncIntervalMinutes: c.scheduler.driveSyncIntervalMinutes,
          driveSyncAtBoot: c.scheduler.driveSyncAtBoot,
          gmailSyncIntervalMinutes: c.scheduler.gmailSyncIntervalMinutes,
          rollupIntervalMinutes: c.scheduler.rollupIntervalMinutes,
          sessionSummaryIntervalMinutes: c.scheduler.sessionSummaryIntervalMinutes,
          embedBackfillIntervalMinutes: c.scheduler.embedBackfillIntervalMinutes,
        }
      : null,
  };
}
