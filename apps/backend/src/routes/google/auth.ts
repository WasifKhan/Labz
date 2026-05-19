import type { FastifyInstance } from "fastify";
import type {
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleStatusResponse,
} from "@labz/contracts";

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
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
}
