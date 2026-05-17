import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../config.js";
import { assertGmailAttachmentInvariants } from "../middleware/security.js";
import { FileTokenStore } from "../providers/google/index.js";
import type { ApprovalsService } from "../services/approvals.js";
import type { AuditLog } from "../services/audit.js";
import { GoogleService } from "../services/google/index.js";
import { AttachmentStageService } from "../services/google-mutations/attachment-stage.js";

export interface BuiltGoogle {
  attachmentStage: AttachmentStageService;
  google: GoogleService;
}

/**
 * Compose the Google read + mutation surfaces. ADR-0030 §3.1 single-
 * path invariant: `AttachmentStageService` is constructed BEFORE
 * `GoogleService` so the gmail-send + draft-create surfaces can
 * resolve handle ids. `assertGmailAttachmentInvariants` runs when
 * the kill-switch is on. `google.ensureBootstrapped()` is awaited
 * before the function returns so the first `/api/google/status` call
 * reflects the bootstrap state.
 */
export async function buildGoogle(args: {
  config: AppConfig;
  audit: AuditLog;
  approvals: ApprovalsService;
  app: FastifyInstance;
}): Promise<BuiltGoogle> {
  const { config, audit, approvals, app } = args;
  // ADR-0030 — attachment staging service is created BEFORE GoogleService
  // so the gmail-send + draft-create surfaces can resolve handle ids.
  const attachmentStage = new AttachmentStageService({
    audit,
    liveFlag: () => config.google.attachmentsLive,
  });
  app.addHook("onClose", async () => {
    attachmentStage.dispose();
  });
  const google = new GoogleService(config, audit, approvals, { attachmentStage });

  if (config.google.attachmentsLive) {
    // ADR-0030 §9.1 — refuse to start with the kill-switch on but the
    // surrounding system unable to honour the contract.
    let storedScopes: string[] | null = null;
    try {
      const store = new FileTokenStore(config.google.tokenPath);
      const tokens = await store.load();
      storedScopes = tokens?.scope ? tokens.scope.split(/\s+/).filter(Boolean) : [];
    } catch {
      storedScopes = [];
    }
    assertGmailAttachmentInvariants(config, {
      currentScopes: storedScopes,
      auditHealthy: typeof audit.append === "function",
    });
  }

  // Best-effort token bootstrap on boot. Awaiting here so the first
  // /api/google/status call after start reflects the bootstrap state
  // (and any failure is audit-logged) rather than racing with it.
  await google.ensureBootstrapped();

  return { attachmentStage, google };
}
