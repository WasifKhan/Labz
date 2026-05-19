import type {
  GmailAttachmentPreviewEntry,
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
} from "@labz/contracts";

import { ValidationError } from "../../errors.js";
import { hasGmailWriteAccess } from "../../providers/google/index.js";

import { AttachmentStageError } from "./attachment-stage.js";
import type { GoogleMutationsBase } from "./_base.js";
import { bindAttachmentHandles } from "./_bind.js";
import { renderEmailPreviewWithAttachments } from "./_gmail-send-helpers.js";
import { isLikelyEmail, stringOr } from "./_shared-helpers.js";
import { parseHandleIds } from "./handle-ids.js";
import { buildMultipartMime } from "./mime-builder.js";

/**
 * Gmail draft-create — ADR-0009 §2 / ADR-0030 attachments. Extracted
 * from `gmail-send.ts` per the locked decomposition plan (Target 10b,
 * 2026-05-17). Audit, approval, and authorization call sites stay
 * byte-for-byte in the same control-flow position as the pre-refactor
 * inline methods on `GoogleGmailSendMutationService`.
 *
 * `bindDraftAttachments` is the per-draft wrapper around the ADR-0030
 * §3.1 single-path invariant in `_bind.ts`; it adds no behaviour of
 * its own — the live-gate / disabled check still lives in exactly one
 * place. The stage-binding call is invoked only from `_bind.ts`.
 */

export function bindDraftAttachments(
  ctx: GoogleMutationsBase,
  handleIds: readonly string[],
): GmailAttachmentPreviewEntry[] {
  return bindAttachmentHandles(ctx, handleIds);
}

export async function prepareDraftCreate(
  ctx: GoogleMutationsBase,
  input: GmailDraftCreateRequest,
): Promise<GmailDraftPrepareResponse> {
  ctx.allow("google.gmail.draft.create");
  const tokens = await ctx.ensureWriteToken("google.gmail.draft.create", hasGmailWriteAccess);
  const to = stringOr(input.to).trim();
  const subject = stringOr(input.subject).trim();
  const text = stringOr(input.text);
  if (!to) throw new ValidationError("to is required");
  if (!isLikelyEmail(to)) throw new ValidationError("to must be a valid email address");
  if (text.length === 0) throw new ValidationError("text is required");
  if (text.length > 16_000) throw new ValidationError("text must be <= 16000 characters");
  if (subject.length > 256) throw new ValidationError("subject must be <= 256 characters");

  const from = await ctx.requireSender();
  const warnings: string[] = [];
  const effectiveSubject =
    subject.length > 0
      ? subject
      : `Draft from Labz · ${new Date().toISOString().slice(0, 16)}Z`;
  if (subject.length === 0) warnings.push("Subject was empty; a default was applied.");

  // ADR-0030 — bind any attachment handle ids the request carries.
  // Single-path invariant (ADR-0030 §3.1) — see `./_bind.ts`.
  const handleIds = parseHandleIds(input.attachments);
  const attachmentPreviews = bindDraftAttachments(ctx, handleIds);

  const target = `google:gmail:draft:${to}`;
  const previewPayload = {
    from,
    to,
    subject: effectiveSubject,
    body: text,
    bodyLength: text.length,
    attachments: attachmentPreviews,
  };
  const approval = ctx.deps.approvals.create({
    actionClass: "google.gmail.draft.create",
    riskClass: "medium",
    reversibility: "reversible",
    intent: `Create a Gmail draft from ${from} to ${to}.`,
    target,
    payloadPreview: renderEmailPreviewWithAttachments(previewPayload),
  });
  const inflight = {
    from,
    to,
    subject: effectiveSubject,
    text,
    accessToken: tokens.accessToken,
    attachmentHandleIds: handleIds,
  };
  return ctx.recordPrepare<GmailDraftPrepareResponse, typeof inflight>({
    actionClass: "google.gmail.draft.create",
    riskClass: "medium",
    reversibility: "reversible",
    target,
    approvalId: approval.id,
    auditDetail: {
      to,
      subjectLength: effectiveSubject.length,
      bodyLength: text.length,
      attachmentCount: handleIds.length,
      attachments: handleIds.map((id) => ({
        handleId: id,
        sha256: ctx.deps.attachmentStage?.peekDigest(id) ?? null,
      })),
    },
    inflight,
    publicPayload: previewPayload,
    build: (envelope) => ({
      prepare: envelope,
      payload: previewPayload,
      warnings,
      timestamp: envelope.preparedAt,
    }),
  });
}

export async function executeDraftCreate(
  ctx: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<GmailDraftExecuteResponse> {
  ctx.allow("google.gmail.draft.create");
  return ctx.executeMedHighAction<
    {
      from: string;
      to: string;
      subject: string;
      text: string;
      accessToken: string;
      attachmentHandleIds: string[];
    },
    { draftId: string; messageId: string; threadId: string }
  >({
    prepareId,
    approvalId,
    actionClass: "google.gmail.draft.create",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight) => {
      const accessToken = await ctx.refreshAccessToken();
      const handleIds = inflight.attachmentHandleIds ?? [];
      let consumed: ReturnType<NonNullable<typeof ctx.deps.attachmentStage>["consume"]> = [];
      const release = () => {
        if (!ctx.deps.attachmentStage) return;
        for (const h of consumed) ctx.deps.attachmentStage.destroy(h.handleId);
      };
      try {
        if (handleIds.length > 0) {
          if (!ctx.deps.attachmentStage || !ctx.deps.attachmentsLive) {
            throw new AttachmentStageError(
              "attachments_not_authorized",
              "Gmail attachments are not authorized in this deployment.",
            );
          }
          consumed = ctx.deps.attachmentStage.consume(handleIds);
        }
        const result =
          consumed.length === 0
            ? await ctx.deps.gmail.createDraft(accessToken, {
                from: inflight.from,
                to: inflight.to,
                subject: inflight.subject,
                text: inflight.text,
              })
            : await ctx.deps.gmail.createDraftMultipart(accessToken, {
                from: inflight.from,
                to: inflight.to,
                subject: inflight.subject,
                mimeBody: buildMultipartMime({
                  from: inflight.from,
                  to: inflight.to,
                  subject: inflight.subject,
                  textBody: inflight.text,
                  attachments: consumed.map((h) => ({
                    filename: h.filename,
                    contentType: h.contentType,
                    bytes: h.bytes,
                    sha256: h.sha256,
                  })),
                }),
              });
        release();
        return {
          providerResourceId: result.draftId,
          auditDetail: {
            to: inflight.to,
            subjectLength: inflight.subject.length,
            bodyLength: inflight.text.length,
            providerDraftId: result.draftId || null,
            providerMessageId: result.messageId || null,
            attachmentCount: consumed.length,
            attachments: consumed.map((h) => ({
              handleId: h.handleId,
              filename: h.filename,
              contentType: h.contentType,
              size: h.size,
              sha256: h.sha256,
            })),
          },
          result,
        };
      } catch (err) {
        release();
        throw err;
      }
    },
  });
}
