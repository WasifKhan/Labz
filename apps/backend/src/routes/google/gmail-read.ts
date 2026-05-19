import type { FastifyInstance } from "fastify";
import type {
  GmailMarkReadResponse,
  GmailMessageDetailResponse,
  GmailSnippetsResponse,
} from "@labz/contracts";

import {
  contentDispositionHeader,
  isInlineSafeMime,
  parseBoolFlag,
  parseLimit,
  pickServeMime,
} from "./_helpers.js";

export async function registerGmailReadRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: { limit?: string; unread?: string };
    Reply: GmailSnippetsResponse;
  }>("/api/google/gmail/recent", async (req) =>
    app.services.google.gmailRecent(parseLimit(req.query.limit), {
      unreadOnly: parseBoolFlag(req.query.unread),
    }),
  );

  // ---- Single-item detail reads ---------------------------------------

  app.get<{
    Params: { id: string };
    Reply: GmailMessageDetailResponse;
  }>("/api/google/gmail/message/:id", async (req) =>
    app.services.google.gmailMessageDetail(req.params.id),
  );

  /**
   * Stream a single attachment's bytes.
   *
   *   GET /api/google/gmail/message/:id/attachment/:attachmentId
   *       ?disposition=inline   (default)
   *       ?disposition=download
   *
   * MIME type and filename come from a fresh Gmail metadata read —
   * never from query / header input — so the route cannot be coerced
   * into serving arbitrary bytes with attacker-chosen Content-Type.
   * `X-Content-Type-Options: nosniff` is always set.
   */
  app.get<{
    Params: { id: string; attachmentId: string };
    Querystring: { disposition?: "inline" | "download" };
  }>(
    "/api/google/gmail/message/:id/attachment/:attachmentId",
    async (req, reply) => {
      const wantDownload = req.query.disposition === "download";
      const result = await app.services.google.gmailAttachment(
        decodeURIComponent(req.params.id),
        decodeURIComponent(req.params.attachmentId),
      );
      if (result.kind === "not-connected") {
        reply.code(503);
        return { error: { code: "service_unavailable" as const, message: result.reason, requestId: req.id } };
      }
      if (result.kind === "not-found") {
        reply.code(404);
        return { error: { code: "not_found" as const, message: result.reason, requestId: req.id } };
      }
      const mime = pickServeMime(result.mimeType);
      const disposition = wantDownload || !isInlineSafeMime(mime)
        ? "attachment"
        : "inline";
      reply
        .header("Content-Type", mime)
        .header("Content-Length", String(result.size))
        .header("Content-Disposition", contentDispositionHeader(disposition, result.filename))
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=0, must-revalidate")
        .header("X-Labz-Audit-Id", result.auditId);
      return reply.send(result.bytes);
    },
  );

  /**
   * Direct "mark as read" — flips UNREAD off on a single Gmail
   * message. Low-risk + reversible per the action catalog; no approval
   * required (inherits the gmail.modify scope already granted for the
   * inbox surface). Wired to the rail row inline button and the
   * detail-view affordance.
   */
  app.post<{
    Params: { id: string };
    Reply: GmailMarkReadResponse;
  }>("/api/google/gmail/message/:id/mark-read", async (req) =>
    app.services.google.markGmailMessageRead(decodeURIComponent(req.params.id)),
  );
}
