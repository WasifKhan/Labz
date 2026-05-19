import { randomUUID } from "node:crypto";

import type {
  GoogleMutationExecuteEnvelope,
  GoogleMutationPrepareEnvelope,
  Reversibility,
  RiskClass,
} from "@labz/contracts";

import {
  ApprovalRequiredError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UpstreamError,
} from "../../errors.js";
import {
  CalendarClient,
  ContactsClient,
  DocsClient,
  DriveClient,
  GmailClient,
  GoogleOAuthClient,
  OAuthUpstreamError,
  type StoredTokens,
  type TokenStore,
} from "../../providers/google/index.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";
import type { AttachmentStageService } from "./attachment-stage.js";

import { errorSummary } from "./_shared-helpers.js";

/**
 * Google mutation service — ADR-0009 §2.
 *
 * Every public method follows the same shape (mirrors gmail-send.ts):
 *
 *   1. `allow(actionClass)` — risk-classify per services/permissions.
 *   2. Load tokens, check the appropriate write scope.
 *   3. Read the current upstream resource when the approval card
 *      needs a before/after diff.
 *   4. Compute structural change summary + content hashes (never
 *      raw diff text in the audit log — ADR-0009 §5).
 *   5. `approvals.create(...)` with a content-rich payload preview;
 *      the operator sees the real mutation in the approval card.
 *   6. Append `<action>.prepare` audit entry; return a prepared
 *      envelope carrying `prepareId` + `approvalId`.
 *
 * On execute:
 *
 *   1. Look up the prepared envelope by id (in-memory map).
 *   2. Refuse if the approval id doesn't match or is non-grant.
 *   3. Mark the prepared envelope consumed BEFORE the upstream
 *      call so a failure cannot be retried against the same
 *      approval (high-risk: one approval, one attempt).
 *   4. Call the surface client; emit `<action>.execute` audit entry
 *      with the redacted detail set documented in ADR-0009 §5.
 *
 * Hard rules (ADR-0009 §6 / docs/security/audit-logging.md):
 *   - Bodies, attendee emails, file content bytes, contact PII, and
 *     full diff text are NEVER persisted to the audit log.
 *   - Persisted: SHA-256 hashes of canonicalized before/after
 *     payloads, structural change summaries, action class, target,
 *     outcome, provider ids.
 *   - Drive permission-modify is the exception in §5: principal
 *     email addresses for ACL grants are recorded (because the ACL
 *     records them anyway). Principals removed are recorded by their
 *     permission id or hash, not their email.
 */

const PREPARE_TTL_MS = 30 * 60_000; // 30 minutes

export interface InternalPrepare<TPayload> {
  prepareId: string;
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  approvalId: string;
  preparedAt: number;
  preparedAtIso: string;
  preparedAuditId: string;
  lastTransitionAuditId: string;
  /** Surface-specific snapshot used by execute to do the actual write. */
  inflight: TPayload;
  /** Public-facing payload returned in prepare response. */
  publicPayload: unknown;
  state: "prepared" | "approval-denied" | "executed" | "failed";
  providerResourceId: string | null;
  failureReason: string | null;
  consumedAt: string | null;
  /** Action-target string used for audit entries. */
  target: string;
  /** Optional pre-computed hashes for audit detail. */
  beforeHash?: string;
  afterHash?: string;
  /** Optional structural summary persisted to audit on execute. */
  structuralSummary?: string;
}

export interface GoogleMutationsDependencies {
  oauth: GoogleOAuthClient | null;
  tokenStore: TokenStore;
  gmail: GmailClient;
  calendar: CalendarClient;
  drive: DriveClient;
  docs: DocsClient;
  contacts: ContactsClient;
  approvals: ApprovalsService;
  audit: AuditLog;
  /** Resolves the connected account's primary email (Labeeb identity pin). */
  resolveSenderEmail: () => Promise<string | null>;
  /** ADR-0030 — attachment staging service. Null when not wired. */
  attachmentStage: AttachmentStageService | null;
  /** ADR-0030 — true iff `LABZ_GMAIL_ATTACHMENTS_LIVE=true`. */
  attachmentsLive: boolean;
}

export class GoogleMutationsBase {
  // NOTE: members below are widened from `protected` → `public` so that the
  // submodule free-functions (see _drive-file-crud.ts, _gmail-draft-create.ts,
  // etc.) can read them through the typed `Context = this` shape used by the
  // shell-class + free-function-body pattern. Visibility-only widening; no
  // behavior change. These remain "internal" by convention — only the
  // sibling submodule files invoke them.
  readonly prepares = new Map<string, InternalPrepare<unknown>>();

  constructor(readonly deps: GoogleMutationsDependencies) {}

  // =========================================================================
  // Gmail draft create
  // =========================================================================

  allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "labeeb" }, actionClass);
    if (outcome.decision === "deny") {
      throw new ForbiddenError(`Action "${actionClass}" denied: ${outcome.reason}`);
    }
    // 'require-approval' is fine; the prepare flow issues the approval explicitly.
  }

  async ensureWriteToken(
    actionClass: string,
    scopeCheck: (scopes: string[]) => boolean,
  ): Promise<StoredTokens> {
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError(
        "Google OAuth is not configured. Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.",
      );
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError(
        "Google is not connected. Visit /api/google/auth/url to start consent.",
      );
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!scopeCheck(scopes)) {
      throw new ServiceUnavailableError(
        `Stored token is missing the write scope required by ${actionClass} (ADR-0009 §1). Re-run consent.`,
      );
    }
    return tokens;
  }

  async refreshAccessToken(): Promise<string> {
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError("Google OAuth is not configured.");
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError("Google is not connected.");
    }
    return tokens.accessToken;
  }

  async requireSender(): Promise<string> {
    const from = await this.deps.resolveSenderEmail();
    if (!from) {
      throw new ServiceUnavailableError(
        "Could not resolve the connected Google account's email address. Check /api/google/status.",
      );
    }
    return from;
  }

  /**
   * Record the prepare envelope, append the prepare audit entry,
   * and build the public response.
   */
  recordPrepare<TResponse, TInflight>(args: {
    actionClass: string;
    riskClass: RiskClass;
    reversibility: Reversibility;
    target: string;
    approvalId: string;
    auditDetail: Record<string, unknown>;
    inflight: TInflight;
    publicPayload: unknown;
    beforeHash?: string;
    afterHash?: string;
    structuralSummary?: string;
    build: (envelope: GoogleMutationPrepareEnvelope) => TResponse;
  }): TResponse {
    const prepareId = `gprep-${randomUUID()}`;
    const preparedAt = Date.now();
    const preparedAtIso = new Date(preparedAt).toISOString();
    const entry = this.deps.audit.append({
      actor: `backend.services.google.${actorSurface(args.actionClass)}`,
      actionClass: `${args.actionClass}.prepare`,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      target: args.target,
      outcome: "success",
      approvalId: args.approvalId,
      detail: {
        prepareId,
        ...args.auditDetail,
      },
    });
    const envelope: GoogleMutationPrepareEnvelope = {
      prepareId,
      state: "prepared",
      approvalId: args.approvalId,
      preparedAt: preparedAtIso,
      updatedAt: preparedAtIso,
      preparedAuditId: entry.id,
      lastTransitionAuditId: entry.id,
      providerResourceId: null,
      failureReason: null,
    };
    const stored: InternalPrepare<TInflight> = {
      prepareId,
      actionClass: args.actionClass,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      approvalId: args.approvalId,
      preparedAt,
      preparedAtIso,
      preparedAuditId: entry.id,
      lastTransitionAuditId: entry.id,
      inflight: args.inflight,
      publicPayload: args.publicPayload,
      state: "prepared",
      providerResourceId: null,
      failureReason: null,
      consumedAt: null,
      target: args.target,
      beforeHash: args.beforeHash,
      afterHash: args.afterHash,
      structuralSummary: args.structuralSummary,
    };
    this.prepares.set(prepareId, stored as InternalPrepare<unknown>);
    return args.build(envelope);
  }

  /**
   * Shared execute path: validates the prepare/approval pair, runs
   * `perform`, and emits the execute-side audit entry.
   */
  async executeMedHighAction<TInflight, TResult>(args: {
    prepareId: string;
    approvalId: string;
    actionClass: string;
    riskClass: RiskClass;
    reversibility: Reversibility;
    perform: (
      inflight: TInflight,
      ctx: { beforeHash?: string; afterHash?: string; structuralSummary?: string },
    ) => Promise<{
      providerResourceId: string | null;
      auditDetail: Record<string, unknown>;
      result: TResult;
    }>;
  }): Promise<GoogleMutationExecuteEnvelope<TResult>> {
    const prepare = this.prepares.get(args.prepareId) as InternalPrepare<TInflight> | undefined;
    if (!prepare) throw new NotFoundError(`prepare "${args.prepareId}" not found`);
    if (prepare.actionClass !== args.actionClass) {
      throw new ForbiddenError(
        `prepare "${args.prepareId}" does not gate ${args.actionClass}.`,
      );
    }
    if (prepare.state === "executed") {
      // Idempotency.
      const envelope = toEnvelope(prepare);
      return {
        prepare: envelope,
        executed: true,
        auditId: prepare.lastTransitionAuditId,
        reason: "prepare was already executed.",
        result: null,
      };
    }
    if (prepare.consumedAt) {
      throw new ForbiddenError("prepare approval has already been consumed.");
    }
    if (prepare.approvalId !== args.approvalId) {
      throw new ForbiddenError(
        "approvalId does not match the prepare. Prepare a new envelope if the approval is stale.",
      );
    }
    if (Date.now() - prepare.preparedAt > PREPARE_TTL_MS) {
      throw new ForbiddenError("prepare envelope expired; prepare a new one.");
    }
    const approval = this.deps.approvals.get(args.approvalId);
    if (!approval) throw new NotFoundError(`Approval "${args.approvalId}" not found.`);
    if (approval.actionClass !== args.actionClass) {
      throw new ForbiddenError(`Approval does not gate ${args.actionClass}.`);
    }
    if (approval.state === "pending") {
      throw new ApprovalRequiredError(
        approval.id,
        "Approval is still pending. Grant it at the approval surface, then retry.",
      );
    }
    if (approval.state === "denied" || approval.state === "expired") {
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: approval.state === "denied" ? "denied" : "timed-out",
        approvalId: args.approvalId,
        detail: { prepareId: args.prepareId, approvalState: approval.state },
      });
      prepare.state = "approval-denied";
      prepare.lastTransitionAuditId = entry.id;
      prepare.consumedAt = new Date().toISOString();
      return {
        prepare: toEnvelope(prepare),
        executed: false,
        auditId: entry.id,
        reason:
          approval.state === "denied"
            ? "Operator denied the action at the approval surface."
            : "Approval expired without a decision.",
        result: null,
      };
    }

    // Mark consumed before the call so a failure cannot retry.
    prepare.consumedAt = new Date().toISOString();

    // First, log the attempt — ADR-0009 §5: prepare → issued → granted → attempt → outcome.
    this.deps.audit.append({
      actor: `backend.services.google.${actorSurface(args.actionClass)}`,
      actionClass: `${args.actionClass}.execute`,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      target: prepare.target,
      outcome: "partial",
      approvalId: args.approvalId,
      detail: { prepareId: args.prepareId, phase: "attempt" },
    });

    try {
      const outcome = await args.perform(prepare.inflight, {
        beforeHash: prepare.beforeHash,
        afterHash: prepare.afterHash,
        structuralSummary: prepare.structuralSummary,
      });
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: "success",
        approvalId: args.approvalId,
        detail: {
          prepareId: args.prepareId,
          phase: "outcome",
          providerResourceId: outcome.providerResourceId,
          ...outcome.auditDetail,
        },
      });
      prepare.state = "executed";
      prepare.providerResourceId = outcome.providerResourceId;
      prepare.lastTransitionAuditId = entry.id;
      return {
        prepare: toEnvelope(prepare),
        executed: true,
        auditId: entry.id,
        reason: `Executed ${args.actionClass}.`,
        result: outcome.result,
      };
    } catch (err) {
      const summary = errorSummary(err);
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: "failure",
        approvalId: args.approvalId,
        detail: {
          prepareId: args.prepareId,
          phase: "outcome",
          error: summary,
        },
      });
      prepare.state = "failed";
      prepare.failureReason = summary;
      prepare.lastTransitionAuditId = entry.id;
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`);
      }
      throw err;
    }
  }
}

export function toEnvelope<T>(p: InternalPrepare<T>): GoogleMutationPrepareEnvelope {
  return {
    prepareId: p.prepareId,
    state: p.state,
    approvalId: p.approvalId,
    preparedAt: p.preparedAtIso,
    updatedAt: new Date().toISOString(),
    preparedAuditId: p.preparedAuditId,
    lastTransitionAuditId: p.lastTransitionAuditId,
    providerResourceId: p.providerResourceId,
    failureReason: p.failureReason,
  };
}

export function actorSurface(actionClass: string): string {
  if (actionClass.startsWith("google.gmail.")) return "gmail";
  if (actionClass.startsWith("google.calendar.")) return "calendar";
  if (actionClass.startsWith("google.drive.")) return "drive";
  if (actionClass.startsWith("google.docs.")) return "docs";
  if (actionClass.startsWith("google.contacts.")) return "contacts";
  return "mutations";
}
