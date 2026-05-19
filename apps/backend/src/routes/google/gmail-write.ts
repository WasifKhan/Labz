import type { FastifyInstance } from "fastify";
import type {
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
  GmailDraftSuggestRequest,
  GmailDraftSuggestResponse,
  GmailLabelModifyExecuteResponse,
  GmailLabelModifyPrepareResponse,
  GmailLabelModifyRequest,
  GmailMessageDeleteExecuteResponse,
  GmailMessageDeletePrepareResponse,
  GmailMessageDeleteRequest,
  GmailMessageTrashExecuteResponse,
  GmailMessageTrashPrepareResponse,
  GmailMessageTrashRequest,
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestionsResponse,
  GmailSendRequest,
  GmailSendResponse,
  GoogleMutationExecuteRequest,
} from "@labz/contracts";

import { parseHandleIds } from "../../services/google-mutations/handle-ids.js";
import {
  arrayField,
  jsonObject,
  optionalString,
  requireString,
  stringField,
} from "../_body.js";
import { parseLimit, parseReplyContext } from "./_helpers.js";

export async function registerGmailWriteRoutes(app: FastifyInstance): Promise<void> {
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
}
