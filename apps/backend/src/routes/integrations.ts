import type { FastifyInstance } from "fastify";
import type { IntegrationsResponse } from "@waz/contracts";

export async function registerIntegrationsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: IntegrationsResponse }>("/api/integrations", async () => {
    return app.services.integrations.toResponse();
  });
}
