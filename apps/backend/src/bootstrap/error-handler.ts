import type { FastifyError, FastifyInstance } from "fastify";

import { AppError, toErrorEnvelope } from "../errors.js";

export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const requestId = req.id;

    if (err instanceof AppError) {
      // Application errors — expected, typed, safe to surface.
      req.log.warn(
        { requestId, code: err.code, statusCode: err.statusCode },
        err.message,
      );
      reply.code(err.statusCode).send(toErrorEnvelope(err, requestId));
      return;
    }

    if (err.validation) {
      // Fastify schema validation — convert to our envelope.
      req.log.warn({ requestId, validation: err.validation }, "validation_error");
      reply.code(400).send(
        toErrorEnvelope(
          new AppError("validation_error", 400, "Invalid request", {
            issues: err.validation,
          }),
          requestId,
        ),
      );
      return;
    }

    // Anything else is a 500. Log the full error server-side; respond
    // with a safe envelope. Never echo upstream stack traces or
    // request payloads.
    req.log.error({ requestId, err }, "unhandled_error");
    reply.code(500).send(
      toErrorEnvelope(
        new AppError("internal_error", 500, "Internal server error"),
        requestId,
      ),
    );
  });

  // 404 envelope.
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send(
      toErrorEnvelope(
        new AppError("not_found", 404, `No route for ${req.method} ${req.url}`),
        req.id,
      ),
    );
  });
}
