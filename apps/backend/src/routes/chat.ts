import type { FastifyInstance } from "fastify";
import type { ChatRequest, ChatResponse } from "@waz/contracts";

import { ValidationError } from "../errors.js";

export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: ChatRequest; Reply: ChatResponse }>(
    "/api/chat",
    async (req, reply) => {
      const body = req.body as Partial<ChatRequest> | null | undefined;
      if (!body || typeof body !== "object") {
        throw new ValidationError("request body must be a JSON object");
      }
      const prompt = body.prompt;
      const model = body.model;
      const result = await app.services.chat.send(
        typeof prompt === "string" ? prompt : "",
        typeof model === "string" ? model : undefined,
      );

      req.log.info(
        {
          auditId: result.auditId,
          model: result.model,
          promptChars: prompt?.length ?? 0,
          responseChars: result.content.length,
          latencyMs: result.latencyMs,
          usage: result.usage ?? null,
        },
        "chat.send",
      );

      reply.send(result);
    },
  );
}
