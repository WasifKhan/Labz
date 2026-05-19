import type { FastifyInstance } from "fastify";
import type { PeopleListResponse } from "@labz/contracts";

/**
 * People-memory roster (ADR-0034).
 *
 * GET /api/people returns the public summary view of every known
 * person in the registry. Read-only. The per-person joking /
 * private / serious / warm packets are chat-system-prompt material
 * and are NEVER returned by this endpoint.
 */
export async function registerPeopleRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: PeopleListResponse }>("/api/people", async (_req, reply) => {
    const out = app.services.peopleMemory.listForApi();
    reply.send(out);
  });
}
