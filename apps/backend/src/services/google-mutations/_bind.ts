import type { GmailAttachmentPreviewEntry } from "@labz/contracts";

import { AttachmentStageError } from "./attachment-stage.js";
import type { GoogleMutationsBase } from "./_base.js";

/**
 * ADR-0030 §3.1 single-path invariant — the **only** call site for
 * `attachmentStage.bind(handleIds)` in the codebase. The prepare-side
 * methods on `GoogleGmailSendMutationService`
 * (`prepareSend` and `prepareDraftCreate`) both delegate here so the
 * live-gate / disabled check stays in exactly one place.
 *
 * Labeeb's 2026-05-17 decision: `attachmentStage.bind(` must appear in
 * EXACTLY one file in `apps/backend/src/`. That file is this one.
 * The 2 internal call sites (the two existing call sites that
 * formerly lived inline in `gmail-send.ts`) are now a single
 * function call — both prepare paths route through
 * `bindAttachmentHandles`, which then performs the bind.
 *
 * Behaviour is preserved byte-for-byte vs. the pre-refactor inline
 * `bindSendAttachments` / `bindDraftAttachments` private methods:
 *   - Empty handle id list returns `[]` without touching the stage.
 *   - Live flag off OR stage missing throws
 *     `AttachmentStageError("attachments_not_authorized", ...)`.
 *   - Otherwise delegates to `attachmentStage.bind` which performs
 *     the per-message size / count cap checks.
 */
export function bindAttachmentHandles(
  self: GoogleMutationsBase,
  handleIds: readonly string[],
): GmailAttachmentPreviewEntry[] {
  if (handleIds.length === 0) return [];
  if (!self.deps.attachmentsLive || !self.deps.attachmentStage) {
    throw new AttachmentStageError(
      "attachments_not_authorized",
      "Gmail attachments are not authorized in this deployment (LABZ_GMAIL_ATTACHMENTS_LIVE=false).",
    );
  }
  return self.deps.attachmentStage.bind(handleIds);
}
