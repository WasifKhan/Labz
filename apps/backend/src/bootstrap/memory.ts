import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../config.js";
import type { DatabaseHandle } from "../db/index.js";
import type { OpenAiEmbeddingProvider } from "../providers/openai-embeddings.js";
import type { OpenAiProvider } from "../providers/openai.js";
import type { AuditLog } from "../services/audit.js";
import type { GoogleService } from "../services/google/index.js";
import { fromFastifyLogger } from "../services/memory/_logger.js";
import { ConversationService } from "../services/memory/conversation.js";
import { PersonalContextBootstrapService } from "../services/memory/context-bootstrap.js";
import {
  DriveTruthSyncService,
  driveSyncMemoryTask,
} from "../services/memory/drive-sync.js";
import {
  EmbeddingBackfillService,
  embedBackfillMemoryTask,
} from "../services/memory/embed-backfill.js";
import { MemoryExtractionService } from "../services/memory/extraction.js";
import {
  GmailMemorySyncService,
  gmailSyncMemoryTask,
} from "../services/memory/gmail-sync.js";
import { MemoryScheduler } from "../services/memory/scheduler.js";
import {
  MemoryRollupService,
  rollupMemoryTask,
} from "../services/memory/rollup.js";
import { StartupContextService } from "../services/memory/startup.js";
import { MemoryStoreService } from "../services/memory/store.js";
import {
  SessionSummarizerService,
  summarizerMemoryTask,
} from "../services/memory/summarizer.js";
import { WidgetSnapshotService } from "../services/memory/widget-snapshots.js";
import type { PersonalContextService } from "../services/personal-context.js";

export interface BuiltMemory {
  conversation: ConversationService;
  memoryStore: MemoryStoreService;
  widgetSnapshots: WidgetSnapshotService;
  memoryExtraction: MemoryExtractionService;
  driveTruthSync: DriveTruthSyncService;
  gmailMemorySync: GmailMemorySyncService;
  contextBootstrap: PersonalContextBootstrapService;
  startupContext: StartupContextService;
  embedBackfill: EmbeddingBackfillService;
  memoryRollup: MemoryRollupService;
  sessionSummarizer: SessionSummarizerService;
  memoryScheduler: MemoryScheduler;
}

export function buildMemory(args: {
  app: FastifyInstance;
  config: AppConfig;
  db: DatabaseHandle;
  audit: AuditLog;
  google: GoogleService;
  llm: OpenAiProvider;
  embedding: OpenAiEmbeddingProvider;
  personalContext: PersonalContextService;
}): BuiltMemory {
  const { app, config, db, audit, google, llm, embedding, personalContext } = args;
  // ADR-0021 — persistent multi-layer memory.
  const conversation = new ConversationService(
    db,
    audit,
    config.memory?.conversationRetentionDays ?? 365,
  );
  const memoryStore = new MemoryStoreService(db, audit, {
    embedder: embedding,
    embeddingConfig: config.memory?.embeddings ?? null,
  });
  const widgetSnapshots = new WidgetSnapshotService(db, audit);
  const memoryExtraction = new MemoryExtractionService(
    memoryStore,
    llm,
    audit,
    config.llm.openaiModel,
    config.llm.openaiTimeoutMs,
  );
  const bgLogger = fromFastifyLogger(app.log);
  const driveTruthSync = new DriveTruthSyncService(
    config,
    google,
    memoryStore,
    audit,
    llm,
    bgLogger,
  );
  const gmailMemorySync = new GmailMemorySyncService(
    google,
    memoryStore,
    audit,
    {
      maxRecordChars: config.memory?.maxRecordChars ?? 1_200,
    },
    bgLogger,
  );
  const contextBootstrap = new PersonalContextBootstrapService(
    config,
    gmailMemorySync,
    driveTruthSync,
    memoryStore,
    audit,
    bgLogger,
  );
  const startupContext = new StartupContextService(
    personalContext,
    conversation,
    memoryStore,
    widgetSnapshots,
    audit,
    contextBootstrap,
  );
  // ADR-0023 + ADR-0024 — embedding backfill, rollup, summarizer,
  // and the scheduler that owns the three intervals.
  const embedBackfill = new EmbeddingBackfillService(memoryStore, audit);
  const memoryRollup = new MemoryRollupService(db, memoryStore, audit, {
    windowDays: config.memory?.rollup?.windowDays ?? 14,
    minDistinctSessions: config.memory?.rollup?.minDistinctSessions ?? 3,
    maxMessagesScanned: config.memory?.rollup?.maxMessagesScanned ?? 500,
    promotedSalience: config.memory?.rollup?.promotedSalience ?? 55,
    maxPromotedSalience: config.memory?.rollup?.maxPromotedSalience ?? 80,
  });
  const sessionSummarizer = new SessionSummarizerService(
    conversation,
    llm,
    audit,
    {
      refreshEveryMessages: config.memory?.summary?.refreshEveryMessages ?? 4,
      maxMessagesScanned: config.memory?.summary?.maxMessagesScanned ?? 24,
      maxSummaryChars: config.memory?.maxSessionSummaryChars ?? 1_200,
    },
    config.llm.openaiModel,
    config.llm.openaiTimeoutMs,
  );
  // ADR-0035 — uniform MemoryTask registry. Order is the scheduling
  // order; the scheduler reads each task's `intervalEnvKey` from the
  // resolved intervals map and skips tasks whose value is 0.
  const memoryTasks = [
    driveSyncMemoryTask(driveTruthSync),
    gmailSyncMemoryTask(gmailMemorySync),
    rollupMemoryTask(memoryRollup),
    summarizerMemoryTask(sessionSummarizer),
    embedBackfillMemoryTask(embedBackfill),
  ];
  const memoryScheduler = new MemoryScheduler(
    memoryTasks,
    audit,
    {
      intervals: {
        LABZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES:
          config.memory?.scheduler?.driveSyncIntervalMinutes ?? 0,
        LABZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES:
          config.memory?.scheduler?.gmailSyncIntervalMinutes ?? 0,
        LABZ_MEMORY_ROLLUP_INTERVAL_MINUTES:
          config.memory?.scheduler?.rollupIntervalMinutes ?? 0,
        LABZ_MEMORY_SUMMARY_INTERVAL_MINUTES:
          config.memory?.scheduler?.sessionSummaryIntervalMinutes ?? 0,
        LABZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES:
          config.memory?.scheduler?.embedBackfillIntervalMinutes ?? 0,
      },
      driveSyncAtBoot: config.memory?.scheduler?.driveSyncAtBoot ?? false,
      startupDelayMs: config.memory?.scheduler?.startupDelayMs ?? 5_000,
    },
    bgLogger,
  );
  app.addHook("onClose", async () => {
    memoryScheduler.stop();
  });

  return {
    conversation,
    memoryStore,
    widgetSnapshots,
    memoryExtraction,
    driveTruthSync,
    gmailMemorySync,
    contextBootstrap,
    startupContext,
    embedBackfill,
    memoryRollup,
    sessionSummarizer,
    memoryScheduler,
  };
}
