import type { FastifyInstance } from "fastify";

import { registerApprovalsRoutes } from "../routes/approvals.js";
import { registerAuditRoutes } from "../routes/audit.js";
import { registerAuthRoutes } from "../routes/auth.js";
import { registerBankingRoutes } from "../routes/banking.js";
import { registerChatRoutes } from "../routes/chat.js";
import { registerContextRoutes } from "../routes/context.js";
import { registerConversationRoutes } from "../routes/conversations.js";
import { registerGoogleRoutes } from "../routes/google.js";
import { registerHealthMetricsRoutes } from "../routes/health-metrics.js";
import { registerHealthRoutes } from "../routes/health.js";
import { registerIntegrationsRoutes } from "../routes/integrations.js";
import { registerJobsRoutes } from "../routes/jobs.js";
import { registerMemoryRoutes } from "../routes/memory.js";
import { registerPeopleRoutes } from "../routes/people.js";
import { registerPhoneRoutes } from "../routes/phone.js";
import { registerPreferencesRoutes } from "../routes/preferences.js";
import { registerSocialRoutes } from "../routes/social.js";
import { registerStatusRoutes } from "../routes/status.js";
import { registerVoiceRoutes } from "../routes/voice.js";
import { registerWeatherRoutes } from "../routes/weather.js";

/**
 * Register every public route family in the order the legacy
 * server.ts wired them. The security gate is an onRequest hook
 * registered earlier in the boot flow, so registration order here
 * is for readability only — but we preserve it so the boot trace is
 * stable.
 */
export async function registerRoutes(app: FastifyInstance): Promise<void> {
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
}
