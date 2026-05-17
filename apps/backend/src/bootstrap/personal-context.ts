import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../config.js";
import type { DatabaseHandle } from "../db/index.js";
import type { AuditLog } from "../services/audit.js";
import type { BankingService } from "../services/banking.js";
import type { GoogleService } from "../services/google/index.js";
import { IntegrationsRegistry } from "../services/integrations.js";
import type { JobsService } from "../services/jobs.js";
import {
  buildOrchestration,
  type OrchestrationService,
} from "../services/orchestration.js";
import { PersonalContextService } from "../services/personal-context.js";
import {
  SqlitePreferencesService,
  type PreferencesService,
} from "../services/preferences.js";
import { WeatherService } from "../services/weather.js";

export interface BuiltPersonalContext {
  preferences: PreferencesService;
  personalContext: PersonalContextService;
}

export function buildPersonalContext(args: {
  config: AppConfig;
  db: DatabaseHandle;
  audit: AuditLog;
  google: GoogleService;
}): BuiltPersonalContext {
  const { config, db, audit, google } = args;
  const preferences = new SqlitePreferencesService(db, audit);
  const personalContext = new PersonalContextService(config, google, preferences);
  return { preferences, personalContext };
}

export interface BuiltOrchestration {
  weather: WeatherService;
  integrations: IntegrationsRegistry;
  orchestration: OrchestrationService;
}

export function buildOrchestrationLayer(args: {
  app: FastifyInstance;
  config: AppConfig;
  audit: AuditLog;
  google: GoogleService;
  jobs: JobsService;
  banking: BankingService;
}): BuiltOrchestration {
  const { app, config, audit, google, jobs, banking } = args;
  const weather = new WeatherService(config, audit, {
    logger: {
      info: (obj, msg) => app.log.info(obj, msg),
      warn: (obj, msg) => app.log.warn(obj, msg),
      error: (obj, msg) => app.log.error(obj, msg),
    },
  });
  const integrations = new IntegrationsRegistry(config, google, jobs, banking);
  const orchestration = buildOrchestration();
  return { weather, integrations, orchestration };
}
