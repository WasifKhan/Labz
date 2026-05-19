import type { FastifyInstance } from "fastify";
import type { AuditListResponse } from "@labz/contracts";

export async function registerAuditRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: { limit?: string; actor?: string; action?: string };
    Reply: AuditListResponse;
  }>("/api/audit", async (req) => {
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const { entries, total } = app.services.audit.list({
      limit: Number.isFinite(limit) ? limit : undefined,
      actorPrefix: req.query.actor,
      actionPrefix: req.query.action,
    });
    return {
      entries,
      total,
      durable: app.services.audit.isDurable(),
      timestamp: new Date().toISOString(),
    };
  });
}
