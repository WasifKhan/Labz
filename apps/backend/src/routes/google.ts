import type { FastifyInstance } from "fastify";
import type {
  CalendarEventCreateExecuteResponse,
  CalendarEventCreatePrepareResponse,
  CalendarEventCreateRequest,
  CalendarEventDeleteExecuteResponse,
  CalendarEventDeletePrepareResponse,
  CalendarEventDeleteRequest,
  CalendarEventDetailResponse,
  CalendarEventModifyExecuteResponse,
  CalendarEventModifyPrepareResponse,
  CalendarEventModifyRequest,
  CalendarSnippetsResponse,
  ContactCreateExecuteResponse,
  ContactCreatePrepareResponse,
  ContactCreateRequest,
  ContactDeleteExecuteResponse,
  ContactDeletePrepareResponse,
  ContactDeleteRequest,
  ContactModifyExecuteResponse,
  ContactModifyPrepareResponse,
  ContactModifyRequest,
  DocsDocumentModifyExecuteResponse,
  DocsDocumentModifyPrepareResponse,
  DocsDocumentModifyRequest,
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
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
  GmailDraftSuggestRequest,
  GmailDraftSuggestResponse,
  GmailLabelModifyExecuteResponse,
  GmailLabelModifyPrepareResponse,
  GmailLabelModifyRequest,
  GmailMarkReadResponse,
  GmailMessageDeleteExecuteResponse,
  GmailMessageDeletePrepareResponse,
  GmailMessageDeleteRequest,
  GmailMessageDetailResponse,
  GmailMessageTrashExecuteResponse,
  GmailMessageTrashPrepareResponse,
  GmailMessageTrashRequest,
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestionsResponse,
  GmailReplyContext,
  GmailSendRequest,
  GmailSendResponse,
  GmailSnippetsResponse,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleMutationExecuteRequest,
  GoogleStatusResponse,
} from "@waz/contracts";

import { ValidationError } from "../errors.js";
import { parseHandleIds } from "../services/google-mutations/handle-ids.js";
import {
  arrayField,
  jsonObject,
  optionalString,
  requireObject,
  requireString,
  stringField,
} from "./_body.js";

export async function registerGoogleRoutes(app: FastifyInstance): Promise<void> {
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
              "Gmail attachments are not authorized in this deployment (WAZ_GMAIL_ATTACHMENTS_LIVE=false).",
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
    Querystring: { limit?: string; unread?: string };
    Reply: GmailSnippetsResponse;
  }>("/api/google/gmail/recent", async (req) =>
    app.services.google.gmailRecent(parseLimit(req.query.limit), {
      unreadOnly: parseBoolFlag(req.query.unread),
    }),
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
        .header("X-Waz-Audit-Id", result.auditId);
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

  app.get<{
    Params: { id: string };
    Reply: CalendarEventDetailResponse;
  }>("/api/google/calendar/event/:id", async (req) =>
    app.services.google.calendarEventDetail(req.params.id),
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
      .header("X-Waz-Audit-Id", result.auditId);
    return reply.send(result.bytes);
  });

  // ---- Gmail draft suggestion (ADR-0011) -----------------------------

  app.post<{
    Body: GmailDraftSuggestRequest;
    Reply: GmailDraftSuggestResponse;
  }>("/api/google/gmail/draft-suggest", async (req) => {
    const body = jsonObject<GmailDraftSuggestRequest>(req.body);
    return app.services.gmailDraftSuggest.suggest({
      messageId: stringField(body, "messageId"),
      userHint: optionalString(body, "userHint"),
    });
  });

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
    const body = jsonObject<GmailPrepareSendRequest>(req.body);
    const replyTo = parseReplyContext(body.replyTo);
    const attachments = parseHandleIds(body.attachments);
    return app.services.google.gmailSend.prepareSend({
      to: stringField(body, "to"),
      subject: stringField(body, "subject"),
      text: stringField(body, "text"),
      ...(replyTo ? { replyTo } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  });

  app.post<{
    Body: GmailSendRequest;
    Reply: GmailSendResponse;
  }>("/api/google/gmail/send", async (req) => {
    const body = jsonObject<GmailSendRequest>(req.body);
    const draftId = requireString(body.draftId, "draftId");
    const approvalId = requireString(body.approvalId, "approvalId");
    return app.services.google.gmailSend.send(draftId, approvalId);
  });

  // ===================================================================
  // Gmail mutation surfaces (ADR-0009 §2)
  // ===================================================================

  // -- Gmail draft create --------------------------------------------
  app.post<{
    Body: GmailDraftCreateRequest;
    Reply: GmailDraftPrepareResponse;
  }>("/api/google/gmail/draft/create/prepare", async (req) => {
    const body = jsonObject<GmailDraftCreateRequest>(req.body);
    const attachments = parseHandleIds(body.attachments);
    return app.services.google.mutations.prepareDraftCreate({
      to: stringField(body, "to"),
      subject: stringField(body, "subject"),
      text: stringField(body, "text"),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: GmailDraftExecuteResponse;
  }>("/api/google/gmail/draft/create", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDraftCreate(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  // -- Gmail label modify --------------------------------------------
  app.post<{
    Body: GmailLabelModifyRequest;
    Reply: GmailLabelModifyPrepareResponse;
  }>("/api/google/gmail/message/modify-labels/prepare", async (req) => {
    const body = jsonObject<GmailLabelModifyRequest>(req.body);
    return app.services.google.mutations.prepareLabelModify({
      messageId: stringField(body, "messageId"),
      addLabelIds: arrayField(body, "addLabelIds"),
      removeLabelIds: arrayField(body, "removeLabelIds"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: GmailLabelModifyExecuteResponse;
  }>("/api/google/gmail/message/modify-labels", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeLabelModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  // -- Gmail message trash -------------------------------------------
  app.post<{
    Body: GmailMessageTrashRequest;
    Reply: GmailMessageTrashPrepareResponse;
  }>("/api/google/gmail/message/trash/prepare", async (req) => {
    const body = jsonObject<GmailMessageTrashRequest>(req.body);
    return app.services.google.mutations.prepareMessageTrash({
      messageId: stringField(body, "messageId"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: GmailMessageTrashExecuteResponse;
  }>("/api/google/gmail/message/trash", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeMessageTrash(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  // -- Gmail message delete (permanent) ------------------------------
  app.post<{
    Body: GmailMessageDeleteRequest;
    Reply: GmailMessageDeletePrepareResponse;
  }>("/api/google/gmail/message/delete/prepare", async (req) => {
    const body = jsonObject<GmailMessageDeleteRequest>(req.body);
    return app.services.google.mutations.prepareMessageDelete({
      messageId: stringField(body, "messageId"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: GmailMessageDeleteExecuteResponse;
  }>("/api/google/gmail/message/delete", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeMessageDelete(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  // ===================================================================
  // Calendar mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: CalendarEventCreateRequest;
    Reply: CalendarEventCreatePrepareResponse;
  }>("/api/google/calendar/event/create/prepare", async (req) => {
    const body = jsonObject<CalendarEventCreateRequest>(req.body);
    return app.services.google.mutations.prepareCalendarEventCreate({
      summary: stringField(body, "summary"),
      description: optionalString(body, "description"),
      location: optionalString(body, "location"),
      start: requireObject(body.start, "start"),
      end: requireObject(body.end, "end"),
      attendees: Array.isArray(body.attendees) ? body.attendees : undefined,
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: CalendarEventCreateExecuteResponse;
  }>("/api/google/calendar/event/create", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeCalendarEventCreate(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: CalendarEventModifyRequest;
    Reply: CalendarEventModifyPrepareResponse;
  }>("/api/google/calendar/event/modify/prepare", async (req) => {
    const body = jsonObject<CalendarEventModifyRequest>(req.body);
    return app.services.google.mutations.prepareCalendarEventModify({
      eventId: stringField(body, "eventId"),
      summary: optionalString(body, "summary"),
      description: optionalString(body, "description"),
      location: optionalString(body, "location"),
      start: body.start ? requireObject(body.start, "start") : undefined,
      end: body.end ? requireObject(body.end, "end") : undefined,
      attendees: Array.isArray(body.attendees) ? body.attendees : undefined,
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: CalendarEventModifyExecuteResponse;
  }>("/api/google/calendar/event/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeCalendarEventModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: CalendarEventDeleteRequest;
    Reply: CalendarEventDeletePrepareResponse;
  }>("/api/google/calendar/event/delete/prepare", async (req) => {
    const body = jsonObject<CalendarEventDeleteRequest>(req.body);
    return app.services.google.mutations.prepareCalendarEventDelete({
      eventId: stringField(body, "eventId"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: CalendarEventDeleteExecuteResponse;
  }>("/api/google/calendar/event/delete", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeCalendarEventDelete(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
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

  // ===================================================================
  // Docs mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: DocsDocumentModifyRequest;
    Reply: DocsDocumentModifyPrepareResponse;
  }>("/api/google/docs/document/modify/prepare", async (req) => {
    const body = jsonObject<DocsDocumentModifyRequest>(req.body);
    return app.services.google.mutations.prepareDocsDocumentModify({
      documentId: stringField(body, "documentId"),
      requests: Array.isArray(body.requests) ? body.requests : [],
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DocsDocumentModifyExecuteResponse;
  }>("/api/google/docs/document/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDocsDocumentModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  // ===================================================================
  // Contacts mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: ContactCreateRequest;
    Reply: ContactCreatePrepareResponse;
  }>("/api/google/contacts/contact/create/prepare", async (req) => {
    const body = jsonObject<ContactCreateRequest>(req.body);
    return app.services.google.mutations.prepareContactCreate({
      givenName: optionalString(body, "givenName"),
      familyName: optionalString(body, "familyName"),
      emails: Array.isArray(body.emails) ? body.emails : undefined,
      phoneNumbers: Array.isArray(body.phoneNumbers) ? body.phoneNumbers : undefined,
      organizations: Array.isArray(body.organizations) ? body.organizations : undefined,
      notes: optionalString(body, "notes"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: ContactCreateExecuteResponse;
  }>("/api/google/contacts/contact/create", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeContactCreate(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: ContactModifyRequest;
    Reply: ContactModifyPrepareResponse;
  }>("/api/google/contacts/contact/modify/prepare", async (req) => {
    const body = jsonObject<ContactModifyRequest>(req.body);
    return app.services.google.mutations.prepareContactModify({
      resourceName: stringField(body, "resourceName"),
      givenName: optionalString(body, "givenName"),
      familyName: optionalString(body, "familyName"),
      emails: Array.isArray(body.emails) ? body.emails : undefined,
      phoneNumbers: Array.isArray(body.phoneNumbers) ? body.phoneNumbers : undefined,
      organizations: Array.isArray(body.organizations) ? body.organizations : undefined,
      notes: optionalString(body, "notes"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: ContactModifyExecuteResponse;
  }>("/api/google/contacts/contact/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeContactModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: ContactDeleteRequest;
    Reply: ContactDeletePrepareResponse;
  }>("/api/google/contacts/contact/delete/prepare", async (req) => {
    const body = jsonObject<ContactDeleteRequest>(req.body);
    return app.services.google.mutations.prepareContactDelete({
      resourceName: stringField(body, "resourceName"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: ContactDeleteExecuteResponse;
  }>("/api/google/contacts/contact/delete", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeContactDelete(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });
}

function parseReplyContext(raw: unknown): GmailReplyContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const threadId = typeof obj.threadId === "string" ? obj.threadId.trim() : "";
  const inReplyToMessageId =
    typeof obj.inReplyToMessageId === "string" ? obj.inReplyToMessageId.trim() : "";
  if (!threadId || !inReplyToMessageId) return undefined;
  // Reject any header injection attempts. The send pipeline also
  // sanitises, but defence-in-depth keeps the route layer honest.
  if (/[\r\n]/.test(threadId) || /[\r\n]/.test(inReplyToMessageId)) {
    throw new ValidationError(
      "replyTo.threadId / replyTo.inReplyToMessageId must not contain newlines",
    );
  }
  const references =
    typeof obj.references === "string" && !/[\r\n]/.test(obj.references)
      ? obj.references
      : null;
  const sourceRaw =
    typeof obj.sourceMessageId === "string" ? obj.sourceMessageId.trim() : "";
  if (sourceRaw && /[\r\n]/.test(sourceRaw)) {
    throw new ValidationError(
      "replyTo.sourceMessageId must not contain newlines",
    );
  }
  return {
    threadId,
    inReplyToMessageId,
    references,
    ...(sourceRaw ? { sourceMessageId: sourceRaw } : {}),
  };
}

function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n;
}

function parseBoolFlag(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

// ---- Attachment streaming helpers ------------------------------------

/**
 * MIME types that are safe to render inline in the browser. Everything
 * else gets `Content-Disposition: attachment` regardless of the
 * client's `disposition` preference, so a malicious upstream MIME
 * (e.g. `text/html`, `image/svg+xml`) cannot land XSS in the
 * frontend's origin.
 */
const INLINE_SAFE_MIME = new Set<string>([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
]);

function isInlineSafeMime(mime: string): boolean {
  return INLINE_SAFE_MIME.has(mime.toLowerCase().split(";")[0]?.trim() ?? "");
}

/**
 * Choose the MIME type to serve. Known-safe types pass through. Any
 * other type is downgraded to `application/octet-stream` so the
 * browser treats the bytes as opaque and never tries to interpret
 * them (combined with `X-Content-Type-Options: nosniff`).
 */
function pickServeMime(rawMime: string): string {
  const lower = (rawMime || "").toLowerCase().split(";")[0]?.trim() ?? "";
  if (INLINE_SAFE_MIME.has(lower)) return lower;
  // Allow a small allow-list of common downloadables to keep their
  // identity so the user's OS picks the right app on save. They will
  // still be served with `Content-Disposition: attachment` below.
  if (
    lower === "application/zip" ||
    lower === "application/msword" ||
    lower === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    lower === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    lower === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    lower === "text/csv"
  ) {
    return lower;
  }
  return "application/octet-stream";
}

/**
 * Build an RFC 5987-encoded `Content-Disposition` value so non-ASCII
 * filenames survive transport. The ASCII fallback strips characters
 * that would break the simple `filename=` form.
 */
function contentDispositionHeader(
  kind: "inline" | "attachment",
  filename: string,
): string {
  const cleaned = filename.replace(/[\r\n"\\/]/g, "_").trim() || "attachment";
  const ascii = cleaned.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(cleaned);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
