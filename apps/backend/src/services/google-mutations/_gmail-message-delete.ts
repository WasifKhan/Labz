import type {
  GmailMessageDeleteExecuteResponse,
  GmailMessageDeletePrepareResponse,
  GmailMessageDeleteRequest,
} from "@labz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";
import { hasGmailWriteAccess } from "../../providers/google/index.js";

import type { GoogleMutationsBase } from "./_base.js";
import { stringOr } from "./_shared-helpers.js";

/**
 * Gmail message-delete (permanent) — extracted from `gmail-send.ts`
 * per the locked decomposition plan (Target 10b, 2026-05-17). Audit,
 * approval, and authorization call sites stay byte-for-byte in the
 * same control-flow position as the pre-refactor inline methods on
 * `GoogleGmailSendMutationService`. This is the only Gmail action
 * class on the high-risk / irreversible row of the audit table.
 */

export async function prepareMessageDelete(
  ctx: GoogleMutationsBase,
  input: GmailMessageDeleteRequest,
): Promise<GmailMessageDeletePrepareResponse> {
  ctx.allow("google.gmail.message.delete");
  const tokens = await ctx.ensureWriteToken(
    "google.gmail.message.delete",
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
    warning: "permanent-delete" as const,
  };
  const approval = ctx.deps.approvals.create({
    actionClass: "google.gmail.message.delete",
    riskClass: "high",
    reversibility: "irreversible",
    intent: `PERMANENTLY DELETE message "${meta.subject}".`,
    target,
    payloadPreview: [
      `From: ${meta.fromAddress}`,
      `Subject: ${meta.subject}`,
      `Received: ${meta.receivedAt}`,
      "Action: permanent delete (bypasses trash, irreversible).",
    ].join("\n"),
  });
  const inflight = { messageId };
  return ctx.recordPrepare<GmailMessageDeletePrepareResponse, typeof inflight>({
    actionClass: "google.gmail.message.delete",
    riskClass: "high",
    reversibility: "irreversible",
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

export async function executeMessageDelete(
  ctx: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<GmailMessageDeleteExecuteResponse> {
  ctx.allow("google.gmail.message.delete");
  return ctx.executeMedHighAction<{ messageId: string }, { messageId: string }>({
    prepareId,
    approvalId,
    actionClass: "google.gmail.message.delete",
    riskClass: "high",
    reversibility: "irreversible",
    perform: async (inflight) => {
      const accessToken = await ctx.refreshAccessToken();
      const result = await ctx.deps.gmail.deleteMessage(accessToken, inflight.messageId);
      return {
        providerResourceId: result.messageId,
        auditDetail: { messageId: result.messageId },
        result,
      };
    },
  });
}
