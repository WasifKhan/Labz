import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import sensible from "@fastify/sensible";
import { randomUUID } from "node:crypto";

import { type AppConfig, loadConfig, redactConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { AppError, toErrorEnvelope } from "./errors.js";
import { OpenAiProvider } from "./providers/openai.js";
import { ElevenLabsSpeechProvider } from "./providers/elevenlabs-speech.js";
import { OpenAiSpeechProvider } from "./providers/openai-speech.js";
import type { SpeechProvider } from "./providers/openai-speech.js";
import { OpenAiEmbeddingProvider } from "./providers/openai-embeddings.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerHealthMetricsRoutes } from "./routes/health-metrics.js";
import { registerStatusRoutes } from "./routes/status.js";
import { registerChatRoutes } from "./routes/chat.js";
import { registerIntegrationsRoutes } from "./routes/integrations.js";
import { registerApprovalsRoutes } from "./routes/approvals.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerGoogleRoutes } from "./routes/google.js";
import { registerJobsRoutes } from "./routes/jobs.js";
import { registerBankingRoutes } from "./routes/banking.js";
import { registerPhoneRoutes } from "./routes/phone.js";
import { registerSocialRoutes } from "./routes/social.js";
import { registerPeopleRoutes } from "./routes/people.js";
import { registerPreferencesRoutes } from "./routes/preferences.js";
import { registerVoiceRoutes } from "./routes/voice.js";
import { registerWeatherRoutes } from "./routes/weather.js";
import { InMemoryApprovalsService, type ApprovalsService } from "./services/approvals.js";
import { InMemoryAuditLog, type AuditLog } from "./services/audit.js";
import { BankingService } from "./services/banking.js";
import { FoundationChatService, type ChatService } from "./services/chat.js";
import { ChatRouterService } from "./services/chat-router/index.js";
import { GmailDraftSuggestService } from "./services/gmail-draft.js";
import { GoogleService } from "./services/google/index.js";
import { HealthService } from "./services/health.js";
import { IntegrationsRegistry } from "./services/integrations.js";
import { CaptchaSolverService } from "./services/captcha/solver.js";
import { JobsService } from "./services/jobs.js";
import {
  buildOrchestration,
  type OrchestrationService,
} from "./services/orchestration.js";
import { PeopleMemoryService } from "./services/people/index.js";
import { PersonalContextService } from "./services/personal-context.js";
import { PhoneService } from "./services/phone.js";
import {
  SqlitePreferencesService,
  type PreferencesService,
} from "./services/preferences.js";
import { SocialService } from "./services/social.js";
import { OpenAiVoiceService, type VoiceService } from "./services/voice.js";
import { WeatherService } from "./services/weather.js";
import { ConversationService } from "./services/memory/conversation.js";
import { MemoryStoreService } from "./services/memory/store.js";
import { MemoryExtractionService } from "./services/memory/extraction.js";
import { WidgetSnapshotService } from "./services/memory/widget-snapshots.js";
import {
  DriveTruthSyncService,
  driveSyncMemoryTask,
} from "./services/memory/drive-sync.js";
import {
  GmailMemorySyncService,
  gmailSyncMemoryTask,
} from "./services/memory/gmail-sync.js";
import { StartupContextService } from "./services/memory/startup.js";
import { PersonalContextBootstrapService } from "./services/memory/context-bootstrap.js";
import {
  EmbeddingBackfillService,
  embedBackfillMemoryTask,
} from "./services/memory/embed-backfill.js";
import {
  MemoryRollupService,
  rollupMemoryTask,
} from "./services/memory/rollup.js";
import {
  SessionSummarizerService,
  summarizerMemoryTask,
} from "./services/memory/summarizer.js";
import { MemoryScheduler } from "./services/memory/scheduler.js";
import { fromFastifyLogger } from "./services/memory/_logger.js";
import { registerMemoryRoutes } from "./routes/memory.js";
import { registerConversationRoutes } from "./routes/conversations.js";
import { registerContextRoutes } from "./routes/context.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { AuthService } from "./services/auth/index.js";
import {
  assertGmailAttachmentInvariants,
  assertProductionAuthInvariants,
  registerSecurityHooks,
} from "./middleware/security.js";
import { AttachmentStageService } from "./services/google-mutations/attachment-stage.js";
import { FileTokenStore } from "./providers/google/index.js";

export interface BackendServices {
  audit: AuditLog;
  approvals: ApprovalsService;
  auth: AuthService;
  banking: BankingService;
  chat: ChatService;
  conversation: ConversationService;
  driveTruthSync: DriveTruthSyncService;
  embedBackfill: EmbeddingBackfillService;
  gmailMemorySync: GmailMemorySyncService;
  google: GoogleService;
  gmailDraftSuggest: GmailDraftSuggestService;
  health: HealthService;
  integrations: IntegrationsRegistry;
  jobs: JobsService;
  memoryRollup: MemoryRollupService;
  memoryStore: MemoryStoreService;
  orchestration: OrchestrationService;
  peopleMemory: PeopleMemoryService;
  personalContext: PersonalContextService;
  phone: PhoneService;
  preferences: PreferencesService;
  sessionSummarizer: SessionSummarizerService;
  social: SocialService;
  startupContext: StartupContextService;
  contextBootstrap: PersonalContextBootstrapService;
  voice: VoiceService;
  weather: WeatherService;
  widgetSnapshots: WidgetSnapshotService;
}

export interface BuildServerOptions {
  /** Override config for tests. Otherwise read from env. */
  config?: AppConfig;
}

export async function buildServer(opts: BuildServerOptions = {}): Promise<FastifyInstance> {
  const config = opts.config ?? loadConfig();

  // ADR-0022 — refuse to start a production deployment with an unsafe
  // auth configuration. Raises early so the error lands in the
  // container logs instead of a silently-open backend.
  assertProductionAuthInvariants(config);

  const app = Fastify({
    // The startup personal-context bootstrap intentionally runs in
    // Fastify's onReady lifecycle so the backend is not marked ready
    // before the first Google memory pass has finished. That pass can
    // take longer than Fastify's default 10s plugin timeout when Gmail
    // or Drive has real work to do.
    pluginTimeout: 300_000,
    // Generate / propagate request ids for log + audit correlation.
    genReqId: (req) =>
      (req.headers["x-request-id"] as string | undefined) ?? randomUUID(),
    logger: {
      level: config.nodeEnv === "production" ? "info" : "debug",
      // Personal data must never be logged at any level. Request and
      // response bodies are intentionally excluded; authorization and
      // cookie headers are redacted. See docs/security/audit-logging.md §3.
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.headers['x-api-key']",
        ],
        remove: true,
      },
      // Structured serializers — keep request/response logs to safe metadata.
      serializers: {
        req(req) {
          return {
            id: req.id,
            method: req.method,
            url: req.url,
            remoteAddress: req.ip,
          };
        },
        res(res) {
          return { statusCode: res.statusCode };
        },
      },
    },
  });

  app.log.info({ config: redactConfig(config) }, "backend.boot");

  await app.register(sensible);

  // CORS — merge the legacy BACKEND_CORS_ORIGINS list with the
  // auth-block's `WAZ_APP_ORIGIN` / `WAZ_ALLOWED_ORIGINS`. Wildcard
  // is never used in production: an empty allowlist effectively
  // disables cross-origin browser access. Same-origin requests
  // (when the frontend is served from the same host as the API) are
  // unaffected.
  const corsOrigins = mergeCorsOrigins(
    config.corsOrigins,
    config.auth?.appOrigin ?? null,
    config.auth?.allowedOrigins ?? [],
  );
  await app.register(cors, {
    origin: corsOrigins.length > 0 ? corsOrigins : false,
    credentials: true,
  });

  // ADR-0030 §3.1 — multipart body parser for the Gmail attachment
  // upload route. Registered at root scope so it ships before any
  // routes are wired and before `setErrorHandler` is set. Limits are
  // conservative: one file part, 25 MB max — matches the §1 / §2 caps.
  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: 25 * 1024 * 1024,
      fieldNameSize: 128,
      fieldSize: 1024,
      fields: 5,
      headerPairs: 64,
    },
  });

  // ---- Services ----
  const db = openDatabase(config.database.sqlitePath);
  app.addHook("onClose", async () => {
    db.close();
  });
  const audit = new InMemoryAuditLog(config.audit.bufferSize);
  const approvals = new InMemoryApprovalsService(
    config.approvals.defaultTtlSeconds,
    audit,
  );
  // ADR-0022 — application sign-in service.
  const auth = new AuthService(config, audit);
  await registerSecurityHooks(app, { config, auth });
  const provider = new OpenAiProvider(config.llm.openaiApiKey);
  // ADR-0020: third authorized OpenAI consumer — the voice agent's
  // TTS surface. Distinct provider class so the LlmProvider seam
  // remains chat-only, and so future SpeechProvider swaps are local
  // to this slot. Provider is auto-detected from credentials
  // (ElevenLabs preferred when its key is set); set
  // `WAZ_TTS_PROVIDER=openai` to force the OpenAI path.
  const speechProvider: SpeechProvider =
    config.llm.ttsProvider === "elevenlabs"
      ? new ElevenLabsSpeechProvider(config.llm.elevenLabsApiKey, {
          stability: config.llm.elevenLabsStability,
          similarityBoost: config.llm.elevenLabsSimilarityBoost,
          style: config.llm.elevenLabsStyle,
          useSpeakerBoost: config.llm.elevenLabsSpeakerBoost,
        })
      : new OpenAiSpeechProvider(config.llm.openaiApiKey);
  // ADR-0023 — fourth authorised OpenAI consumer (semantic memory
  // retrieval). The provider is only consumed by MemoryStoreService
  // and EmbeddingBackfillService; no route embeds user input directly.
  const embeddingProvider = new OpenAiEmbeddingProvider(config.llm.openaiApiKey);
  // ADR-0030 — attachment staging service is created BEFORE GoogleService
  // so the gmail-send + draft-create surfaces can resolve handle ids.
  const attachmentStage = new AttachmentStageService({
    audit,
    liveFlag: () => config.google.attachmentsLive,
  });
  app.addHook("onClose", async () => {
    attachmentStage.dispose();
  });
  const google = new GoogleService(config, audit, approvals, { attachmentStage });

  if (config.google.attachmentsLive) {
    // ADR-0030 §9.1 — refuse to start with the kill-switch on but the
    // surrounding system unable to honour the contract.
    let storedScopes: string[] | null = null;
    try {
      const store = new FileTokenStore(config.google.tokenPath);
      const tokens = await store.load();
      storedScopes = tokens?.scope ? tokens.scope.split(/\s+/).filter(Boolean) : [];
    } catch {
      storedScopes = [];
    }
    assertGmailAttachmentInvariants(config, {
      currentScopes: storedScopes,
      auditHealthy: typeof audit.append === "function",
    });
  }
  const preferences = new SqlitePreferencesService(db, audit);
  const personalContext = new PersonalContextService(config, google, preferences);
  // ADR-0021 — persistent multi-layer memory.
  const conversation = new ConversationService(
    db,
    audit,
    config.memory?.conversationRetentionDays ?? 365,
  );
  const memoryStore = new MemoryStoreService(db, audit, {
    embedder: embeddingProvider,
    embeddingConfig: config.memory?.embeddings ?? null,
  });
  const widgetSnapshots = new WidgetSnapshotService(db, audit);
  const memoryExtraction = new MemoryExtractionService(
    memoryStore,
    provider,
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
    provider,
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
    provider,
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
        WAZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES:
          config.memory?.scheduler?.driveSyncIntervalMinutes ?? 0,
        WAZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES:
          config.memory?.scheduler?.gmailSyncIntervalMinutes ?? 0,
        WAZ_MEMORY_ROLLUP_INTERVAL_MINUTES:
          config.memory?.scheduler?.rollupIntervalMinutes ?? 0,
        WAZ_MEMORY_SUMMARY_INTERVAL_MINUTES:
          config.memory?.scheduler?.sessionSummaryIntervalMinutes ?? 0,
        WAZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES:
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
  const chatRouter = new ChatRouterService({
    config,
    provider,
    audit,
    google,
    memoryStore,
  });
  const peopleMemory = new PeopleMemoryService({ audit });
  const chat = new FoundationChatService({
    config,
    provider,
    audit,
    personalContext,
    conversation,
    memoryStore,
    memoryExtraction,
    sessionSummarizer,
    contextBootstrap,
    chatRouter,
    peopleMemory,
  });
  // ADR-0011: second authorised LlmProvider consumer. The seam used here
  // is the same `LlmProvider` interface — no new SDK import.
  const gmailDraftSuggest = new GmailDraftSuggestService({
    config,
    provider,
    oauth: google.getOAuthClient(),
    gmail: google.getGmailClient(),
    audit,
    personalContext,
  });
  const captchaSolver = new CaptchaSolverService(config, audit);
  const jobs = new JobsService(config, audit, approvals, db, {
    google,
    captchaSolver,
    llmProvider: provider,
  });
  const banking = new BankingService(config, audit);
  const phone = new PhoneService(config, audit);
  const voice = new OpenAiVoiceService(config, speechProvider, audit);
  const weather = new WeatherService(config, audit, {
    logger: {
      info: (obj, msg) => app.log.info(obj, msg),
      warn: (obj, msg) => app.log.warn(obj, msg),
      error: (obj, msg) => app.log.error(obj, msg),
    },
  });
  const health = new HealthService(config, audit);
  const social = new SocialService(config, audit);
  const integrations = new IntegrationsRegistry(config, google, jobs, banking);
  const orchestration = buildOrchestration();

  // Best-effort token bootstrap on boot. Awaiting here so the first
  // /api/google/status call after start reflects the bootstrap state
  // (and any failure is audit-logged) rather than racing with it.
  await google.ensureBootstrapped();

  app.decorate("appConfig", config);
  app.decorate("services", {
    audit,
    approvals,
    auth,
    banking,
    chat,
    conversation,
    driveTruthSync,
    embedBackfill,
    gmailMemorySync,
    google,
    gmailDraftSuggest,
    health,
    integrations,
    jobs,
    memoryRollup,
    memoryStore,
    orchestration,
    peopleMemory,
    personalContext,
    phone,
    preferences,
    sessionSummarizer,
    social,
    startupContext,
    contextBootstrap,
    voice,
    weather,
    widgetSnapshots,
  });

  // ADR-0024 — start the memory scheduler after services are
  // decorated so any tick has every service it could need. The
  // scheduler's own `start()` is idempotent and waits for the
  // configured startup delay before the first tick.
  app.addHook("onReady", async () => {
    try {
      await contextBootstrap.start("server-ready");
    } catch (err) {
      app.log.error({ err }, "memory.context-bootstrap.failed");
    }
    memoryScheduler.start();
  });

  // ---- Routes ----
  // Auth routes register first so that PUBLIC_PATHS resolves them
  // before any gated handler can intercept (Fastify ordering is by
  // registration, but the security gate is an onRequest hook that
  // runs before any handler regardless — this order is for
  // readability only).
  await registerAuthRoutes(app);
  await registerHealthRoutes(app);
  await registerStatusRoutes(app);
  await registerChatRoutes(app);
  await registerIntegrationsRoutes(app);
  await registerApprovalsRoutes(app);
  await registerAuditRoutes(app);
  await registerGoogleRoutes(app);
  await registerJobsRoutes(app);
  await registerBankingRoutes(app);
  await registerPhoneRoutes(app);
  await registerHealthMetricsRoutes(app);
  await registerSocialRoutes(app);
  await registerPeopleRoutes(app);
  await registerPreferencesRoutes(app);
  await registerVoiceRoutes(app);
  await registerWeatherRoutes(app);
  await registerMemoryRoutes(app);
  await registerConversationRoutes(app);
  await registerContextRoutes(app);

  // ---- Error handler ----
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const requestId = req.id;

    if (err instanceof AppError) {
      // Application errors — expected, typed, safe to surface.
      req.log.warn(
        { requestId, code: err.code, statusCode: err.statusCode },
        err.message,
      );
      reply.code(err.statusCode).send(toErrorEnvelope(err, requestId));
      return;
    }

    if (err.validation) {
      // Fastify schema validation — convert to our envelope.
      req.log.warn({ requestId, validation: err.validation }, "validation_error");
      reply.code(400).send(
        toErrorEnvelope(
          new AppError("validation_error", 400, "Invalid request", {
            issues: err.validation,
          }),
          requestId,
        ),
      );
      return;
    }

    // Anything else is a 500. Log the full error server-side; respond
    // with a safe envelope. Never echo upstream stack traces or
    // request payloads.
    req.log.error({ requestId, err }, "unhandled_error");
    reply.code(500).send(
      toErrorEnvelope(
        new AppError("internal_error", 500, "Internal server error"),
        requestId,
      ),
    );
  });

  // 404 envelope.
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send(
      toErrorEnvelope(
        new AppError("not_found", 404, `No route for ${req.method} ${req.url}`),
        req.id,
      ),
    );
  });

  return app;
}

/**
 * Merge the legacy `BACKEND_CORS_ORIGINS` list with the auth-block's
 * `WAZ_APP_ORIGIN` / `WAZ_ALLOWED_ORIGINS`. Removes duplicates,
 * strips trailing slashes. Never returns "*".
 */
function mergeCorsOrigins(
  base: string[],
  appOrigin: string | null,
  allowed: string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const v = raw.trim().replace(/\/$/, "");
    if (!v || v === "*" || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  for (const v of base) push(v);
  if (appOrigin) push(appOrigin);
  for (const v of allowed) push(v);
  return out;
}

async function main() {
  const app = await buildServer();
  const config = app.appConfig;

  try {
    await app.listen({ host: config.host, port: config.port });
    app.log.info(`Waz backend listening on http://${config.host}:${config.port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      app.log.info({ signal }, "shutting down");
      await app.close();
      process.exit(0);
    });
  }
}

declare module "fastify" {
  interface FastifyInstance {
    appConfig: AppConfig;
    services: BackendServices;
  }
}

// Only start the server if this module is run directly. Allows tests
// to import buildServer() without bringing up a listener.
const entry = process.argv[1];
if (entry && (entry.endsWith("server.js") || entry.endsWith("server.ts"))) {
  void main();
}
