import type { FastifyInstance } from "fastify";

import { ValidationError } from "../../errors.js";

export async function registerAttachmentRoutes(app: FastifyInstance): Promise<void> {
  // ADR-0030 §3.1 — multipart upload for Gmail attachments. The
  // `@fastify/multipart` plugin is registered at the root in
  // server.ts so it ships before the routes and before
  // `setErrorHandler` is wired.
  app.post(
    "/api/google/gmail/attachment/upload",
    async (req, reply) => {
      if (!app.appConfig.google.attachmentsLive) {
        return reply.code(403).send({
          error: {
            code: "forbidden",
            message:
              "Gmail attachments are not authorized in this deployment (LABZ_GMAIL_ATTACHMENTS_LIVE=false).",
            details: { code: "attachments_not_authorized" },
            requestId: req.id,
          },
        });
      }
      const ct = (req.headers["content-type"] ?? "").toString().toLowerCase();
      if (!ct.includes("multipart/form-data")) {
        throw new ValidationError("Content-Type must be multipart/form-data");
      }
      const file = await req.file();
      if (!file) {
        throw new ValidationError("expected exactly one file part named 'file'");
      }
      if (file.fieldname !== "file" && file.fieldname !== "attachment") {
        throw new ValidationError(`unexpected field "${file.fieldname}"; expected "file"`);
      }
      const declaredType = (file.mimetype ?? "application/octet-stream").toString();
      const filename = (file.filename ?? "untitled").toString();

      const stage = app.services.google.attachmentStage;
      if (!stage) {
        throw new ValidationError("attachment-stage service is not wired");
      }

      const regions: Buffer[] = [];
      let reserved = 0;
      try {
        for await (const chunk of file.file) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          if (reserved + buf.byteLength > 25 * 1024 * 1024) {
            file.file.destroy();
            throw new ValidationError("attachment exceeds 25 MB per-file cap");
          }
          // Reserve cross-request before we commit to holding the chunk.
          // Throws `capacity` (507) when the global cap would be exceeded
          // — counts every in-flight upload, not just this one.
          stage.reserveInflight(buf.byteLength);
          reserved += buf.byteLength;
          regions.push(buf);
        }
        if (file.file.truncated) {
          throw new ValidationError("attachment was truncated by the body parser");
        }
        const bytes = Buffer.concat(regions);
        const handle = await stage.stage({
          filename,
          contentType: declaredType,
          bytes,
          regions,
        });
        return handle;
      } finally {
        // Always release — `stage()` accounts the buffer under
        // `liveByteCount`, so the inflight reservation must go back to
        // zero whether the upload succeeded, failed validation, or
        // was rejected by the cap check itself.
        stage.releaseInflight(reserved);
      }
    },
  );
}
