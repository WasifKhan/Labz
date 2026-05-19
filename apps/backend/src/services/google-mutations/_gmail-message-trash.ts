import type {
  GmailMessageTrashExecuteResponse,
  GmailMessageTrashPrepareResponse,
  GmailMessageTrashRequest,
} from "@labz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";
import { hasGmailWriteAccess } from "../../providers/google/index.js";

import type { GoogleMutationsBase } from "./_base.js";
import { stringOr } from "./_shared-helpers.js";

/**
 * Gmail message-trash — extracted from `gmail-send.ts` per the locked
 * decomposition plan (Target 10b, 2026-05-17). Audit, approval, and
 * authorization call sites stay byte-for-byte in the same control-
 * flow position as the pre-refactor inline methods on
 * `GoogleGmailSendMutationService`.
 */

export async function prepareMessageTrash(
  ctx: GoogleMutationsBase,
  input: GmailMessageTrashRequest,
): Promise<GmailMessageTrashPrepareResponse> {
  ctx.allow("google.gmail.message.trash");
  const tokens = await ctx.ensureWriteToken(
    "google.gmail.message.trash",
    hasGmailWriteAccess,
  );
  const messageId = stringOr(input.messageId).trim();
  if (!messageId) throw new ValidationError("messageId is required");
  const meta = await ctx.deps.gmail.getMessageMetadata(tokens.accessToken, messageId);
  if (!meta) throw new NotFoundError(`Gmail message "${messageId}" not found.`);
  const target = `google:gmail:message:${messageId}`;
  const payload = {
    messageId,
    subject: meta.subject,
    fromAddress: meta.fromAddress,
    receivedAt: meta.receivedAt,
  };
  const approval = ctx.deps.approvals.create({
    actionClass: "google.gmail.message.trash",
    riskClass: "medium",
    reversibility: "reversible",
    intent: `Move message "${meta.subject}" to Gmail trash.`,
    target,
    payloadPreview: [
      `From: ${meta.fromAddress}`,
      `Subject: ${meta.subject}`,
      `Received: ${meta.receivedAt}`,
      "Action: move to Gmail trash (reversible ~30 days).",
    ].join("\n"),
  });
  const inflight = { messageId };
  return ctx.recordPrepare<GmailMessageTrashPrepareResponse, typeof inflight>({
    actionClass: "google.gmail.message.trash",
    riskClass: "medium",
    reversibility: "reversible",
    target,
    approvalId: approval.id,
    auditDetail: { messageId, subjectLength: meta.subject.length },
    inflight,
    publicPayload: payload,
    build: (envelope) => ({
      prepare: envelope,
      payload,
      timestamp: envelope.preparedAt,
    }),
  });
}

export async function executeMessageTrash(
  ctx: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<GmailMessageTrashExecuteResponse> {
  ctx.allow("google.gmail.message.trash");
  return ctx.executeMedHighAction<{ messageId: string }, { messageId: string }>({
    prepareId,
    approvalId,
    actionClass: "google.gmail.message.trash",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight) => {
      const accessToken = await ctx.refreshAccessToken();
      const result = await ctx.deps.gmail.trashMessage(accessToken, inflight.messageId);
      return {
        providerResourceId: result.messageId,
        auditDetail: { messageId: result.messageId },
        result,
      };
    },
  });
}
