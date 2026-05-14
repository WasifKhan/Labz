import type { FastifyInstance } from "fastify";
import type {
  CalendarSnippetsResponse,
  DriveSnippetsResponse,
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestionsResponse,
  GmailSendRequest,
  GmailSendResponse,
  GmailSnippetsResponse,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleStatusResponse,
} from "@waz/contracts";

import { ValidationError } from "../errors.js";

export async function registerGoogleRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: GoogleStatusResponse }>(
    "/api/google/status",
    async () => app.services.google.status(),
  );

  app.get<{ Reply: GoogleAuthUrlResponse }>(
    "/api/google/auth/url",
    async () => app.services.google.createAuthorizationUrl(),
  );

  /**
   * OAuth callback. Google redirects the browser here with
   *   ?code=...&state=...   (success)
   *   ?error=access_denied (failure)
   *
   * Default behavior: 302 redirect to a UI URL so the page can show
   * a connected / error state. If the client requests JSON via the
   * Accept header, a typed envelope is returned instead — useful
   * for tests and curl debugging.
   */
  app.get<{
    Querystring: { code?: string; state?: string; error?: string };
  }>("/api/google/auth/callback", async (req, reply) => {
    const { code, state, error } = req.query;
    const result = await app.services.google.handleCallback(code, state, error);
    const wantsJson = (req.headers.accept ?? "").includes("application/json");
    if (wantsJson) {
      if (result.ok) {
        reply.code(200).send({ ok: true });
      } else {
        reply.code(400).send({ ok: false, reason: result.reason });
      }
      return;
    }
    const cfg = app.appConfig.google;
    const target = result.ok
      ? cfg.successRedirectUrl
      : `${cfg.failureRedirectUrl}${cfg.failureRedirectUrl.includes("?") ? "&" : "?"}reason=${encodeURIComponent(
          result.reason,
        )}`;
    reply.redirect(target, 302);
  });

  app.post<{ Reply: GoogleDisconnectResponse }>(
    "/api/google/disconnect",
    async () => app.services.google.disconnect(),
  );

  app.get<{
    Querystring: { limit?: string };
    Reply: GmailSnippetsResponse;
  }>("/api/google/gmail/recent", async (req) =>
    app.services.google.gmailRecent(parseLimit(req.query.limit)),
  );

  app.get<{
    Querystring: { limit?: string };
    Reply: CalendarSnippetsResponse;
  }>("/api/google/calendar/upcoming", async (req) =>
    app.services.google.calendarUpcoming(parseLimit(req.query.limit)),
  );

  app.get<{
    Querystring: { limit?: string };
    Reply: DriveSnippetsResponse;
  }>("/api/google/drive/recent", async (req) =>
    app.services.google.driveRecent(parseLimit(req.query.limit)),
  );

  // ---- Gmail send (ADR-0006) ------------------------------------------

  app.get<{
    Querystring: { limit?: string };
    Reply: GmailRecipientSuggestionsResponse;
  }>("/api/google/gmail/recipient-suggestions", async (req) =>
    app.services.google.gmailSend.suggestRecipients(
      parseLimit(req.query.limit) ?? 25,
    ),
  );

  app.post<{
    Body: GmailPrepareSendRequest;
    Reply: GmailPrepareSendResponse;
  }>("/api/google/gmail/prepare-send", async (req) => {
    const body = req.body as Partial<GmailPrepareSendRequest> | null;
    if (!body || typeof body !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    return app.services.google.gmailSend.prepareSend({
      to: typeof body.to === "string" ? body.to : "",
      subject: typeof body.subject === "string" ? body.subject : "",
      text: typeof body.text === "string" ? body.text : "",
    });
  });

  app.post<{
    Body: GmailSendRequest;
    Reply: GmailSendResponse;
  }>("/api/google/gmail/send", async (req) => {
    const body = req.body as Partial<GmailSendRequest> | null;
    if (!body || typeof body !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    if (typeof body.draftId !== "string" || !body.draftId) {
      throw new ValidationError("draftId is required");
    }
    if (typeof body.approvalId !== "string" || !body.approvalId) {
      throw new ValidationError("approvalId is required");
    }
    return app.services.google.gmailSend.send(body.draftId, body.approvalId);
  });
}

function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n;
}
