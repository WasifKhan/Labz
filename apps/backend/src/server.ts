import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import sensible from "@fastify/sensible";
import { randomUUID } from "node:crypto";

import * as bootstrap from "./bootstrap/index.js";
import { type AppConfig, loadConfig, redactConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { InMemoryApprovalsService } from "./services/approvals.js";
import { InMemoryAuditLog } from "./services/audit.js";

export type { BackendServices } from "./bootstrap/_types.js";
import type { BackendServices } from "./bootstrap/_types.js";

export interface BuildServerOptions {
  /** Override config for tests. Otherwise read from env. */
  config?: AppConfig;
}

export async function buildServer(opts: BuildServerOptions = {}): Promise<FastifyInstance> {
  // 1. Load config.
  const config = opts.config ?? loadConfig();

  // 2. ADR-0022 — refuse to start a production deployment with an unsafe
  // auth configuration. Raises early so the error lands in the
  // container logs instead of a silently-open backend. MUST run before
  // any service constructor.
  bootstrap.assertProductionAuthInvariants(config);

  // 3. Fastify init + logger + CORS + multipart.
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

  // 4. Open the database and register its shutdown hook. Kept inline
  //    in server.ts so the onClose binding lives next to the handle
  //    the rest of the boot composes over.
  const db = openDatabase(config.database.sqlitePath);
  app.addHook("onClose", async () => {
    db.close();
  });

  // 5. Audit + approvals.
  const audit = new InMemoryAuditLog(config.audit.bufferSize);
  const approvals = new InMemoryApprovalsService(
    config.approvals.defaultTtlSeconds,
    audit,
  );

  // 6. ADR-0022 — application sign-in service + security hooks. Hooks
  //    MUST be registered before route registration so the auth gate
  //    can intercept anything that isn't on PUBLIC_PATHS.
  const auth = bootstrap.buildAuth(config, audit);
  await bootstrap.registerSecurityHooks(app, { config, auth });

  // 7. Provider seam (LLM + speech + embedding).
  const providers = bootstrap.buildProviders(config);

  // 8. Google read + mutation surfaces. ADR-0030: AttachmentStageService
  //    is constructed BEFORE GoogleService, the invariant assert runs
  //    when the kill-switch is on, and `google.ensureBootstrapped()`
  //    is awaited inside buildGoogle.
  const { google } = await bootstrap.buildGoogle({ config, audit, approvals, app });

  // 9. Preferences + personal context + memory subsystem.
  const { preferences, personalContext } = bootstrap.buildPersonalContext({
    config,
    db,
    audit,
    google,
  });
  const memory = bootstrap.buildMemory({
    app,
    config,
    db,
    audit,
    google,
    llm: providers.llm,
    embedding: providers.embedding,
    personalContext,
  });

  // 10. Chat + Gmail draft suggest.
  const chatBundle = bootstrap.buildChat({
    config,
    llm: providers.llm,
    audit,
    google,
    memoryStore: memory.memoryStore,
    personalContext,
    conversation: memory.conversation,
    memoryExtraction: memory.memoryExtraction,
    sessionSummarizer: memory.sessionSummarizer,
    contextBootstrap: memory.contextBootstrap,
  });

  // 11. Jobs + captcha solver.
  const { jobs } = bootstrap.buildJobs({
    config,
    audit,
    approvals,
    db,
    google,
    llm: providers.llm,
  });

  // 12. Banking / phone / voice / weather / health / social / orchestration.
  const banking = bootstrap.buildBanking({ config, audit });
  const phone = bootstrap.buildPhone({ config, audit });
  const voice = bootstrap.buildVoice({ config, speech: providers.speech, audit });
  const health = bootstrap.buildHealth({ config, audit });
  const social = bootstrap.buildSocial({ config, audit });
  const { weather, integrations, orchestration } =
    bootstrap.buildOrchestrationLayer({
      app,
      config,
      audit,
      google,
      jobs,
      banking,
    });

  // 13. Decorate the Fastify instance so route handlers can resolve
  //     `app.services.*`.
  app.decorate("appConfig", config);
  const services: BackendServices = {
    audit,
    approvals,
    auth,
    banking,
    chat: chatBundle.chat,
    conversation: memory.conversation,
    driveTruthSync: memory.driveTruthSync,
    embedBackfill: memory.embedBackfill,
    gmailMemorySync: memory.gmailMemorySync,
    google,
    gmailDraftSuggest: chatBundle.gmailDraftSuggest,
    health,
    integrations,
    jobs,
    memoryRollup: memory.memoryRollup,
    memoryStore: memory.memoryStore,
    orchestration,
    peopleMemory: chatBundle.peopleMemory,
    personalContext,
    phone,
    preferences,
    sessionSummarizer: memory.sessionSummarizer,
    social,
    startupContext: memory.startupContext,
    contextBootstrap: memory.contextBootstrap,
    voice,
    weather,
    widgetSnapshots: memory.widgetSnapshots,
  };
  app.decorate("services", services);

  // 14. ADR-0024 — start the memory scheduler after services are
  //     decorated so any tick has every service it could need. The
  //     scheduler's own `start()` is idempotent and waits for the
  //     configured startup delay before the first tick.
  app.addHook("onReady", async () => {
    try {
      await memory.contextBootstrap.start("server-ready");
    } catch (err) {
      app.log.error({ err }, "memory.context-bootstrap.failed");
    }
    memory.memoryScheduler.start();
  });

  // 15. Register all public route families in the documented order.
  await bootstrap.registerRoutes(app);

  // 16. Error + 404 envelopes.
  bootstrap.installErrorHandler(app);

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
