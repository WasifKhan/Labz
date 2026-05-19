import type {
  GmailLabelModifyExecuteResponse,
  GmailLabelModifyPrepareResponse,
  GmailLabelModifyRequest,
} from "@labz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";
import { hasGmailWriteAccess } from "../../providers/google/index.js";

import type { GoogleMutationsBase } from "./_base.js";
import { sanitizeStringArray, stringOr } from "./_shared-helpers.js";

/**
 * Gmail label-modify — extracted from `gmail-send.ts` per the locked
 * decomposition plan (Target 10b, 2026-05-17). Audit, approval, and
 * authorization call sites stay byte-for-byte in the same control-
 * flow position as the pre-refactor inline methods on
 * `GoogleGmailSendMutationService`.
 */

export async function prepareLabelModify(
  ctx: GoogleMutationsBase,
  input: GmailLabelModifyRequest,
): Promise<GmailLabelModifyPrepareResponse> {
  ctx.allow("google.gmail.message.modify-labels");
  const tokens = await ctx.ensureWriteToken(
    "google.gmail.message.modify-labels",
    hasGmailWriteAccess,
  );
  const messageId = stringOr(input.messageId).trim();
  if (!messageId) throw new ValidationError("messageId is required");
  const add = sanitizeStringArray(input.addLabelIds);
  const remove = sanitizeStringArray(input.removeLabelIds);
  if (add.length === 0 && remove.length === 0) {
    throw new ValidationError("at least one of addLabelIds/removeLabelIds must be non-empty");
  }
  const meta = await ctx.deps.gmail.getMessageMetadata(tokens.accessToken, messageId);
  if (!meta) throw new NotFoundError(`Gmail message "${messageId}" not found.`);
  const currentLabels: string[] = []; // gmail.getMessageMetadata minimises; we rely on Google to merge.
  const target = `google:gmail:message:${messageId}`;
  const payload = {
    messageId,
    currentLabelIds: currentLabels,
    addLabelIds: add,
    removeLabelIds: remove,
    subject: meta.subject,
  };
  const approval = ctx.deps.approvals.create({
    actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium",
    reversibility: "reversible",
    intent: `Modify labels on message "${meta.subject}".`,
    target,
    payloadPreview: [
      `Message: ${meta.subject}`,
      `Add labels: ${add.join(", ") || "(none)"}`,
      `Remove labels: ${remove.join(", ") || "(none)"}`,
    ].join("\n"),
  });
  const inflight = { messageId, add, remove };
  return ctx.recordPrepare<GmailLabelModifyPrepareResponse, typeof inflight>({
    actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium",
    reversibility: "reversible",
    target,
    approvalId: approval.id,
    auditDetail: {
      messageId,
      addLabelCount: add.length,
      removeLabelCount: remove.length,
    },
    inflight,
    publicPayload: payload,
    build: (envelope) => ({
      prepare: envelope,
      payload,
      timestamp: envelope.preparedAt,
    }),
  });
}

export async function executeLabelModify(
  ctx: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<GmailLabelModifyExecuteResponse> {
  ctx.allow("google.gmail.message.modify-labels");
  return ctx.executeMedHighAction<
    { messageId: string; add: string[]; remove: string[] },
    { messageId: string; labelIds: string[] }
  >({
    prepareId,
    approvalId,
    actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight) => {
      const accessToken = await ctx.refreshAccessToken();
      const result = await ctx.deps.gmail.modifyMessageLabels(accessToken, inflight.messageId, {
        addLabelIds: inflight.add,
        removeLabelIds: inflight.remove,
      });
      return {
        providerResourceId: result.messageId,
        auditDetail: {
          messageId: result.messageId,
          addLabelCount: inflight.add.length,
          removeLabelCount: inflight.remove.length,
          resultLabelCount: result.labelIds.length,
        },
        result,
      };
    },
  });
}
