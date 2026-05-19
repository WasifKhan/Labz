import type { FastifyInstance } from "fastify";
import type {
  ConversationDetailResponse,
  ConversationListResponse,
} from "@labz/contracts";

import { NotFoundError } from "../errors.js";

/**
 * Conversation inspection surface (ADR-0021).
 *
 * These endpoints are read-only and exist so the eventual memory
 * dashboard can browse the persistent log. The frontend doesn't
 * call them on every render — only when Labeeb explicitly opens
 * the history.
 */
export async function registerConversationRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: ConversationListResponse }>(
    "/api/conversations",
    async (_req, reply) => {
      const sessions = app.services.conversation.recentSessions(50);
      reply.send({
        sessions,
        timestamp: new Date().toISOString(),
      });
    },
  );

  app.get<{ Params: { id: string }; Reply: ConversationDetailResponse }>(
    "/api/conversations/:id",
    async (req, reply) => {
      const session = app.services.conversation.getSession(req.params.id);
      if (!session) {
        throw new NotFoundError(`No conversation with id ${req.params.id}`);
      }
      const messages = app.services.conversation.sessionMessages(session.id);
      reply.send({
        session,
        messages,
        timestamp: new Date().toISOString(),
      });
    },
  );
}
