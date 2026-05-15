import type { FastifyInstance } from "fastify";
import type {
  DeleteUserPreferenceResponse,
  SetUserPreferenceRequest,
  SetUserPreferenceResponse,
  UserPreferencesResponse,
} from "@waz/contracts";

import { NotFoundError, ValidationError } from "../errors.js";

/**
 * Durable user-preferences surface (ADR-0015).
 *
 * Thin HTTP layer over `PreferencesService`. Three endpoints:
 *   - `GET    /api/preferences`            → list all preferences
 *   - `PUT    /api/preferences/:key`       → upsert one preference
 *   - `DELETE /api/preferences/:key`       → delete one preference
 *
 * Every call is risk-classified + audit-logged inside the service.
 * The route layer only does request shaping and HTTP status mapping.
 */
export async function registerPreferencesRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get<{ Reply: UserPreferencesResponse }>(
    "/api/preferences",
    async (_req, reply) => {
      const preferences = app.services.preferences.list();
      reply.send({
        preferences,
        timestamp: new Date().toISOString(),
      });
    },
  );

  app.put<{
    Params: { key: string };
    Body: SetUserPreferenceRequest;
    Reply: SetUserPreferenceResponse;
  }>("/api/preferences/:key", async (req, reply) => {
    const key = req.params.key;
    const body = req.body as Partial<SetUserPreferenceRequest> | null | undefined;
    if (!body || typeof body !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    if (!("value" in body)) {
      throw new ValidationError("request body must include `value`");
    }

    const { preference, auditId } = app.services.preferences.set({
      key,
      value: body.value,
      source: body.source,
      note: body.note,
    });
    req.log.info(
      {
        auditId,
        key: preference.key,
        source: preference.source,
      },
      "preferences.set",
    );
    reply.send({
      preference,
      auditId,
      timestamp: preference.updatedAt,
    });
  });

  app.delete<{
    Params: { key: string };
    Reply: DeleteUserPreferenceResponse;
  }>("/api/preferences/:key", async (req, reply) => {
    const { key, deleted, auditId } = app.services.preferences.delete(
      req.params.key,
    );
    if (!deleted) {
      throw new NotFoundError(`No preference exists for key "${key}".`);
    }
    req.log.info({ auditId, key }, "preferences.delete");
    reply.send({
      key,
      deleted,
      auditId,
      timestamp: new Date().toISOString(),
    });
  });
}
