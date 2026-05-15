import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import sensible from "@fastify/sensible";
import { randomUUID } from "node:crypto";

import { type AppConfig, loadConfig, redactConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { AppError, toErrorEnvelope } from "./errors.js";
import { OpenAiProvider } from "./providers/openai.js";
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
import { registerPreferencesRoutes } from "./routes/preferences.js";
import { InMemoryApprovalsService, type ApprovalsService } from "./services/approvals.js";
import { InMemoryAuditLog, type AuditLog } from "./services/audit.js";
import { BankingService } from "./services/banking.js";
import { FoundationChatService, type ChatService } from "./services/chat.js";
import { GmailDraftSuggestService } from "./services/gmail-draft.js";
import { GoogleService } from "./services/google.js";
import { HealthService } from "./services/health.js";
import { IntegrationsRegistry } from "./services/integrations.js";
import { CaptchaSolverService } from "./services/captcha/solver.js";
import { JobsService } from "./services/jobs.js";
import {
  buildOrchestration,
  type OrchestrationService,
} from "./services/orchestration.js";
import { PersonalContextService } from "./services/personal-context.js";
import { PhoneService } from "./services/phone.js";
import {
  SqlitePreferencesService,
  type PreferencesService,
} from "./services/preferences.js";
import { SocialService } from "./services/social.js";

export interface BackendServices {
  audit: AuditLog;
  approvals: ApprovalsService;
  banking: BankingService;
  chat: ChatService;
  google: GoogleService;
  gmailDraftSuggest: GmailDraftSuggestService;
  health: HealthService;
  integrations: IntegrationsRegistry;
  jobs: JobsService;
  orchestration: OrchestrationService;
  personalContext: PersonalContextService;
  phone: PhoneService;
  preferences: PreferencesService;
  social: SocialService;
}

export interface BuildServerOptions {
  /** Override config for tests. Otherwise read from env. */
  config?: AppConfig;
}

export async function buildServer(opts: BuildServerOptions = {}): Promise<FastifyInstance> {
  const config = opts.config ?? loadConfig();

  const app = Fastify({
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
  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true,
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
  const provider = new OpenAiProvider(config.llm.openaiApiKey);
  const google = new GoogleService(config, audit, approvals);
  const preferences = new SqlitePreferencesService(db, audit);
  const personalContext = new PersonalContextService(config, google, preferences);
  const chat = new FoundationChatService(config, provider, audit, personalContext);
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
  });
  const banking = new BankingService(config, audit);
  const phone = new PhoneService(config, audit);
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
    banking,
    chat,
    google,
    gmailDraftSuggest,
    health,
    integrations,
    jobs,
    orchestration,
    personalContext,
    phone,
    preferences,
    social,
  });

  // ---- Routes ----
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
  await registerPreferencesRoutes(app);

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
