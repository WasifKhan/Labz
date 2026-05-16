import type { FastifyInstance } from "fastify";
import type {
  DriveTruthSyncResponse,
  MemoryDeleteResponse,
  MemoryEmbedBackfillResponse,
  MemoryListResponse,
  MemoryRollupResponse,
  MemorySessionSummarizeResponse,
  MemoryUpsertRequest,
  MemoryUpsertResponse,
} from "@waz/contracts";

import { NotFoundError, ValidationError } from "../errors.js";

/**
 * Memory inspection + scheduled-task entry points
 * (ADR-0021 + ADR-0023 + ADR-0024).
 */
export async function registerMemoryRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: MemoryListResponse }>("/api/memory", async (_req, reply) => {
    const records = app.services.memoryStore.list();
    reply.send({
      records,
      total: records.length,
      timestamp: new Date().toISOString(),
    });
  });

  app.put<{ Body: MemoryUpsertRequest; Reply: MemoryUpsertResponse }>(
    "/api/memory",
    async (req, reply) => {
      const body = req.body as Partial<MemoryUpsertRequest> | null | undefined;
      if (!body || typeof body !== "object") {
        throw new ValidationError("request body must be a JSON object");
      }
      const record = app.services.memoryStore.upsert({
        id: body.id,
        kind: body.kind as MemoryUpsertRequest["kind"],
        key: body.key ?? null,
        content: typeof body.content === "string" ? body.content : "",
        source: body.source,
        sourceLabel: body.sourceLabel,
        salience: body.salience,
        expiresAt: body.expiresAt ?? null,
      });
      // The upsert audit entry id is not surfaced through the
      // store API (it returns the record), so the route looks it
      // up via the audit log indirectly — for the foundation slice
      // we synthesise a marker; downstream consumers should rely
      // on the record id, not the audit id.
      reply.send({
        record,
        auditId: `memory.write:${record.id}`,
      });
    },
  );

  app.delete<{ Params: { id: string }; Reply: MemoryDeleteResponse }>(
    "/api/memory/:id",
    async (req, reply) => {
      const { id } = req.params;
      const { deleted, auditId } = app.services.memoryStore.delete(id);
      reply.send({
        id,
        deleted,
        auditId,
        timestamp: new Date().toISOString(),
      });
    },
  );

  app.post<{ Reply: DriveTruthSyncResponse }>(
    "/api/memory/sync-drive",
    async (_req, reply) => {
      const out = await app.services.driveTruthSync.sync();
      reply.send(out);
    },
  );

  app.post<{ Reply: MemoryEmbedBackfillResponse }>(
    "/api/memory/embed-backfill",
    async (_req, reply) => {
      const out = await app.services.embedBackfill.run();
      reply.send(out);
    },
  );

  app.post<{ Reply: MemoryRollupResponse }>(
    "/api/memory/rollup",
    async (_req, reply) => {
      const out = await app.services.memoryRollup.run();
      reply.send({ ...out, generatedAt: new Date().toISOString() });
    },
  );

  app.post<{ Params: { id: string }; Reply: MemorySessionSummarizeResponse }>(
    "/api/memory/sessions/:id/summarize",
    async (req, reply) => {
      const result = await app.services.sessionSummarizer.refresh(req.params.id);
      if (result.skipped === "no-session") {
        throw new NotFoundError(`No conversation with id ${req.params.id}`);
      }
      reply.send({
        sessionId: result.sessionId,
        summary: result.summary,
        summaryUpdatedAt: result.summaryUpdatedAt,
        usedLlm: result.usedLlm,
      });
    },
  );
}
