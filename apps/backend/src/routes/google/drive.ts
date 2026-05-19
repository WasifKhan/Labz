import type { FastifyInstance } from "fastify";
import type {
  DriveFileCreateExecuteResponse,
  DriveFileCreatePrepareResponse,
  DriveFileCreateRequest,
  DriveFileDeleteExecuteResponse,
  DriveFileDeletePrepareResponse,
  DriveFileDeleteRequest,
  DriveFileMoveExecuteResponse,
  DriveFileMovePrepareResponse,
  DriveFileMoveRequest,
  DriveFileRenameExecuteResponse,
  DriveFileRenamePrepareResponse,
  DriveFileRenameRequest,
  DriveFileDetailResponse,
  DriveFilePreviewResponse,
  DriveFileUpdateContentExecuteResponse,
  DriveFileUpdateContentPrepareResponse,
  DriveFileUpdateContentRequest,
  DrivePermissionModifyExecuteResponse,
  DrivePermissionModifyPrepareResponse,
  DrivePermissionModifyRequest,
  DriveSnippetsResponse,
  GoogleMutationExecuteRequest,
} from "@labz/contracts";

import {
  arrayField,
  jsonObject,
  optionalString,
  requireString,
  stringField,
} from "../_body.js";
import {
  contentDispositionHeader,
  isInlineSafeMime,
  parseLimit,
  pickServeMime,
} from "./_helpers.js";

export async function registerDriveRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: { limit?: string };
    Reply: DriveSnippetsResponse;
  }>("/api/google/drive/recent", async (req) =>
    app.services.google.driveRecent(parseLimit(req.query.limit)),
  );

  app.get<{
    Params: { id: string };
    Reply: DriveFileDetailResponse;
  }>("/api/google/drive/file/:id", async (req) =>
    app.services.google.driveFileDetail(req.params.id),
  );

  app.get<{
    Params: { id: string };
    Reply: DriveFilePreviewResponse;
  }>("/api/google/drive/file/:id/preview", async (req) =>
    app.services.google.driveFilePreview(req.params.id),
  );

  /**
   * Drive content stream (ADR-0012). Serves the bytes of a Drive file
   * for inline preview (images, PDF) or download. The MIME type and
   * filename used in response headers come from a fresh
   * `drive.file.read` — never from query / header / URL params — so a
   * tampered client cannot coerce the route into serving arbitrary
   * bytes with an attacker-chosen Content-Type. `pickServeMime()`
   * defangs anything outside the inline-safe allowlist; `nosniff` is
   * always set; oversized files return a typed 413 envelope.
   */
  app.get<{
    Params: { id: string };
    Querystring: { disposition?: "inline" | "download" };
  }>("/api/google/drive/file/:id/content", async (req, reply) => {
    const wantDownload = req.query.disposition === "download";
    const result = await app.services.google.driveFileContent(
      decodeURIComponent(req.params.id),
    );
    if (result.kind === "not-connected") {
      reply.code(503);
      return {
        error: {
          code: "service_unavailable" as const,
          message: result.reason,
          requestId: req.id,
        },
      };
    }
    if (result.kind === "not-found") {
      reply.code(404);
      return {
        error: {
          code: "not_found" as const,
          message: result.reason,
          requestId: req.id,
        },
      };
    }
    if (result.kind === "unsupported") {
      reply.code(415);
      return {
        error: {
          code: "validation_error" as const,
          message: result.reason,
          requestId: req.id,
          details: { mimeType: result.mimeType },
        },
      };
    }
    if (result.kind === "too-large") {
      reply.code(413);
      return {
        error: {
          code: "validation_error" as const,
          message: result.reason,
          requestId: req.id,
          details: { size: result.size, cap: result.cap },
        },
      };
    }
    const mime = pickServeMime(result.mimeType);
    const disposition =
      wantDownload || !isInlineSafeMime(mime) ? "attachment" : "inline";
    reply
      .header("Content-Type", mime)
      .header("Content-Length", String(result.byteSize))
      .header(
        "Content-Disposition",
        contentDispositionHeader(disposition, result.filename),
      )
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, max-age=0, must-revalidate")
      .header("X-Labz-Audit-Id", result.auditId);
    return reply.send(result.bytes);
  });

  // ===================================================================
  // Drive mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: DriveFileCreateRequest;
    Reply: DriveFileCreatePrepareResponse;
  }>("/api/google/drive/file/create/prepare", async (req) => {
    const body = jsonObject<DriveFileCreateRequest>(req.body);
    return app.services.google.mutations.prepareDriveFileCreate({
      name: stringField(body, "name"),
      mimeType: stringField(body, "mimeType"),
      parentId: optionalString(body, "parentId"),
      text: optionalString(body, "text"),
      bytesBase64: optionalString(body, "bytesBase64"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DriveFileCreateExecuteResponse;
  }>("/api/google/drive/file/create", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDriveFileCreate(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: DriveFileUpdateContentRequest;
    Reply: DriveFileUpdateContentPrepareResponse;
  }>("/api/google/drive/file/update-content/prepare", async (req) => {
    const body = jsonObject<DriveFileUpdateContentRequest>(req.body);
    return app.services.google.mutations.prepareDriveFileUpdateContent({
      fileId: stringField(body, "fileId"),
      mimeType: stringField(body, "mimeType"),
      text: optionalString(body, "text"),
      bytesBase64: optionalString(body, "bytesBase64"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DriveFileUpdateContentExecuteResponse;
  }>("/api/google/drive/file/update-content", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDriveFileUpdateContent(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: DriveFileRenameRequest;
    Reply: DriveFileRenamePrepareResponse;
  }>("/api/google/drive/file/rename/prepare", async (req) => {
    const body = jsonObject<DriveFileRenameRequest>(req.body);
    return app.services.google.mutations.prepareDriveFileRename({
      fileId: stringField(body, "fileId"),
      newName: stringField(body, "newName"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DriveFileRenameExecuteResponse;
  }>("/api/google/drive/file/rename", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDriveFileRename(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: DriveFileMoveRequest;
    Reply: DriveFileMovePrepareResponse;
  }>("/api/google/drive/file/move/prepare", async (req) => {
    const body = jsonObject<DriveFileMoveRequest>(req.body);
    return app.services.google.mutations.prepareDriveFileMove({
      fileId: stringField(body, "fileId"),
      newParentId: stringField(body, "newParentId"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DriveFileMoveExecuteResponse;
  }>("/api/google/drive/file/move", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDriveFileMove(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: DriveFileDeleteRequest;
    Reply: DriveFileDeletePrepareResponse;
  }>("/api/google/drive/file/delete/prepare", async (req) => {
    const body = jsonObject<DriveFileDeleteRequest>(req.body);
    return app.services.google.mutations.prepareDriveFileDelete({
      fileId: stringField(body, "fileId"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DriveFileDeleteExecuteResponse;
  }>("/api/google/drive/file/delete", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDriveFileDelete(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  // Drive permission modify — the lone class that shares data externally.
  app.post<{
    Body: DrivePermissionModifyRequest;
    Reply: DrivePermissionModifyPrepareResponse;
  }>("/api/google/drive/permission/modify/prepare", async (req) => {
    const body = jsonObject<DrivePermissionModifyRequest>(req.body);
    return app.services.google.mutations.prepareDrivePermissionModify({
      fileId: stringField(body, "fileId"),
      add: Array.isArray(body.add) ? body.add : [],
      remove: arrayField(body, "remove"),
      updateRoles: Array.isArray(body.updateRoles) ? body.updateRoles : [],
      sendNotificationEmail:
        typeof body.sendNotificationEmail === "boolean"
          ? body.sendNotificationEmail
          : undefined,
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DrivePermissionModifyExecuteResponse;
  }>("/api/google/drive/permission/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDrivePermissionModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });
}
