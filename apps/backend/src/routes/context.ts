import type { FastifyInstance } from "fastify";
import type {
  ContextReadinessResponse,
  PersonalContextSyncResponse,
  StartupContextResponse,
} from "@labz/contracts";

/**
 * Startup-context surface (ADR-0021).
 *
 * GET /api/context/startup returns the compact context bundle the
 * frontend uses to bootstrap a personalised session. The bundle is
 * built from local SQLite only — no external API calls — so the
 * call is fast and never blocks on a third-party.
 */
export async function registerContextRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: StartupContextResponse }>(
    "/api/context/startup",
    async (_req, reply) => {
      const bundle = await app.services.startupContext.build();
      reply.send(bundle);
    },
  );

  app.get<{ Reply: ContextReadinessResponse }>(
    "/api/context/readiness",
    async (_req, reply) => {
      reply.send({
        generatedAt: new Date().toISOString(),
        sources: app.services.contextBootstrap.readiness(),
      });
    },
  );

  app.post<{ Reply: PersonalContextSyncResponse }>(
    "/api/context/sync",
    async (_req, reply) => {
      const out = await app.services.contextBootstrap.syncNow("api");
      reply.send(out);
    },
  );
}
