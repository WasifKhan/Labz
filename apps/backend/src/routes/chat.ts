import type { FastifyInstance } from "fastify";
import type { ChatRequest, ChatResponse } from "@labz/contracts";

import { jsonObject } from "./_body.js";

export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: ChatRequest; Reply: ChatResponse }>(
    "/api/chat",
    async (req, reply) => {
      const body = jsonObject<ChatRequest>(req.body);
      const prompt = body.prompt;
      const model = body.model;
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;
      const surface = typeof body.surface === "string" ? body.surface : undefined;
      const result = await app.services.chat.send({
        prompt: typeof prompt === "string" ? prompt : "",
        modelOverride: typeof model === "string" ? model : undefined,
        sessionId,
        surface,
      });

      req.log.info(
        {
          auditId: result.auditId,
          model: result.model,
          promptChars: prompt?.length ?? 0,
          responseChars: result.content.length,
          latencyMs: result.latencyMs,
          usage: result.usage ?? null,
          sessionId: result.sessionId,
          memoryUsed: result.memoryUsed,
        },
        "chat.send",
      );

      reply.send(result);
    },
  );
}
