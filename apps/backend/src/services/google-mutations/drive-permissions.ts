import { createHash, randomUUID } from "node:crypto";
import type {
  CalendarAttendeeContract,
  CalendarEventCreateExecuteResponse,
  CalendarEventCreatePrepareResponse,
  CalendarEventCreateRequest,
  CalendarEventDeleteExecuteResponse,
  CalendarEventDeletePrepareResponse,
  CalendarEventDeleteRequest,
  CalendarEventModifyExecuteResponse,
  CalendarEventModifyPrepareResponse,
  CalendarEventModifyRequest,
  CalendarEventPreparePayload,
  CalendarEventTimeInput,
  CalendarEventView,
  ContactCreateExecuteResponse,
  ContactCreatePrepareResponse,
  ContactCreateRequest,
  ContactDeleteExecuteResponse,
  ContactDeletePrepareResponse,
  ContactDeleteRequest,
  ContactModifyExecuteResponse,
  ContactModifyPrepareResponse,
  ContactModifyRequest,
  ContactView,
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
  DriveFileUpdateContentExecuteResponse,
  DriveFileUpdateContentPrepareResponse,
  DriveFileUpdateContentRequest,
  DrivePermissionDiff,
  DrivePermissionModifyExecuteResponse,
  DrivePermissionModifyPrepareResponse,
  DrivePermissionModifyRequest,
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
  GmailLabelModifyExecuteResponse,
  GmailLabelModifyPrepareResponse,
  GmailLabelModifyRequest,
  GmailMessageDeleteExecuteResponse,
  GmailMessageDeletePrepareResponse,
  GmailMessageDeleteRequest,
  GmailMessageTrashExecuteResponse,
  GmailMessageTrashPrepareResponse,
  GmailMessageTrashRequest,
  GoogleMutationExecuteEnvelope,
  GoogleMutationPrepareEnvelope,
  Reversibility,
  RiskClass,
} from "@waz/contracts";

import {
  ApprovalRequiredError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UpstreamError,
  ValidationError,
} from "../../errors.js";
import {
  CalendarClient,
  ContactsClient,
  DocsClient,
  DriveClient,
  GmailClient,
  GoogleOAuthClient,
  OAuthUpstreamError,
  hasCalendarWriteAccess,
  hasContactsWriteAccess,
  hasDocsWriteAccess,
  hasDriveWriteAccess,
  hasGmailWriteAccess,
  type CalendarAttendeeInput,
  type CalendarEventInput,
  type CalendarEventModification,
  type CalendarEventResource,
  type ContactInput,
  type ContactResource,
  type DriveFileResource,
  type DrivePermissionInput,
  type DrivePermissionRecord,
  type StoredTokens,
  type TokenStore,
} from "../../providers/google/index.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import { authorize, describeAction } from "../permissions.js";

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

interface InternalPrepare<TPayload> {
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
  /** Resolves the connected account's primary email (Wasif identity pin). */
  resolveSenderEmail: () => Promise<string | null>;
}

import { GoogleCalendarMutationsService } from "./calendar-mutations.js";
import { GoogleMutationsBase } from "./helpers.js";
import { DRIVE_PERMISSION_ROLES, calendarToView, canonicalize, classifyCalendarModifyAction, computeLinkShareTransition, contactToView, decodeBody, diffContactFields, isLikelyEmail, normalizeAttendee, renderCalendarPreview, renderContactPreview, renderEmailPreview, renderPermissionPreview, sanitizeContactEmails, sanitizeContactOrgs, sanitizeContactPhones, sanitizePermission, sanitizeStringArray, sha256Hex, sha256HexBytes, stringOr, summarizeCalendarChange, summarizeDocsRequests } from "./helpers.js";

export class GoogleDrivePermissionsMutationService extends GoogleCalendarMutationsService {
  async prepareDriveFileCreate(
    input: DriveFileCreateRequest,
  ): Promise<DriveFileCreatePrepareResponse> {
    this.allow("google.drive.file.create");
    await this.ensureWriteToken("google.drive.file.create", hasDriveWriteAccess);
    const name = stringOr(input.name).trim();
    if (!name) throw new ValidationError("name is required");
    const mimeType = stringOr(input.mimeType).trim();
    if (!mimeType) throw new ValidationError("mimeType is required");
    const { bytes, contentPreview, size } = decodeBody(input.text, input.bytesBase64, mimeType);
    const payload = {
      name,
      mimeType,
      parentId: input.parentId ?? null,
      size,
      contentPreview,
    };
    const target = `google:drive:file:new`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.create",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Create Drive file "${name}".`,
      target,
      payloadPreview: [
        `Name: ${name}`,
        `Mime: ${mimeType}`,
        `Parent: ${input.parentId ?? "(My Drive root)"}`,
        `Size: ${size} bytes`,
        "",
        contentPreview || "(binary content; preview omitted)",
      ].join("\n"),
    });
    const afterHash = bytes ? sha256HexBytes(bytes) : sha256Hex("");
    const inflight = {
      name,
      mimeType,
      parents: input.parentId ? [input.parentId] : undefined,
      bytes,
    };
    return this.recordPrepare<DriveFileCreatePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.create",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        name,
        mimeType,
        parentId: input.parentId ?? null,
        size,
        afterContentHash: afterHash,
      },
      inflight,
      publicPayload: payload,
      afterHash,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileCreate(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileCreateExecuteResponse> {
    this.allow("google.drive.file.create");
    return this.executeMedHighAction<
      { name: string; mimeType: string; parents: string[] | undefined; bytes: Buffer | null },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.create",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const created = await this.deps.drive.createFile(accessToken, {
          name: inflight.name,
          mimeType: inflight.mimeType,
          parents: inflight.parents,
          bytes: inflight.bytes ? new Uint8Array(inflight.bytes) : undefined,
        });
        return {
          providerResourceId: created.id,
          auditDetail: {
            fileId: created.id,
            name: created.name,
            mimeType: created.mimeType,
            size: created.size,
            afterContentHash: ctx.afterHash ?? null,
          },
          result: { fileId: created.id, name: created.name, webViewLink: created.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileUpdateContent(
    input: DriveFileUpdateContentRequest,
  ): Promise<DriveFileUpdateContentPrepareResponse> {
    this.allow("google.drive.file.update-content");
    const tokens = await this.ensureWriteToken(
      "google.drive.file.update-content",
      hasDriveWriteAccess,
    );
    const fileId = stringOr(input.fileId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    const mimeType = stringOr(input.mimeType).trim();
    if (!mimeType) throw new ValidationError("mimeType is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const { bytes, contentPreview, size } = decodeBody(input.text, input.bytesBase64, mimeType);
    const payload = {
      fileId,
      name: existing.name,
      mimeType,
      beforeSize: existing.size,
      afterSize: size,
      contentPreview,
    };
    const target = `google:drive:file:${fileId}`;
    const beforeHash = existing.md5Checksum ?? sha256Hex(`drive:size:${existing.size ?? 0}`);
    const afterHash = bytes ? sha256HexBytes(bytes) : sha256Hex("");
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.update-content",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Replace content of Drive file "${existing.name}".`,
      target,
      payloadPreview: [
        `File: ${existing.name}`,
        `Mime: ${mimeType}`,
        `Before size: ${existing.size ?? "unknown"} bytes`,
        `After size: ${size} bytes`,
        "",
        contentPreview || "(binary content; preview omitted)",
      ].join("\n"),
    });
    const inflight = { fileId, mimeType, bytes };
    return this.recordPrepare<DriveFileUpdateContentPrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.update-content",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        mimeType,
        beforeSize: existing.size,
        afterSize: size,
        beforeContentHash: beforeHash,
        afterContentHash: afterHash,
      },
      inflight,
      publicPayload: payload,
      beforeHash,
      afterHash,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileUpdateContent(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileUpdateContentExecuteResponse> {
    this.allow("google.drive.file.update-content");
    return this.executeMedHighAction<
      { fileId: string; mimeType: string; bytes: Buffer | null },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.update-content",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.updateFileContent(accessToken, inflight.fileId, {
          mimeType: inflight.mimeType,
          bytes: inflight.bytes ? new Uint8Array(inflight.bytes) : undefined,
        });
        return {
          providerResourceId: updated.id,
          auditDetail: {
            fileId: updated.id,
            size: updated.size,
            beforeContentHash: ctx.beforeHash ?? null,
            afterContentHash: ctx.afterHash ?? null,
          },
          result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileRename(
    input: DriveFileRenameRequest,
  ): Promise<DriveFileRenamePrepareResponse> {
    this.allow("google.drive.file.rename");
    const tokens = await this.ensureWriteToken("google.drive.file.rename", hasDriveWriteAccess);
    const fileId = stringOr(input.fileId).trim();
    const newName = stringOr(input.newName).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    if (!newName) throw new ValidationError("newName is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    if (existing.name === newName) {
      throw new ValidationError("newName is identical to current name");
    }
    const payload = { fileId, oldName: existing.name, newName };
    const target = `google:drive:file:${fileId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.rename",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Rename Drive file "${existing.name}" → "${newName}".`,
      target,
      payloadPreview: [`Old: ${existing.name}`, `New: ${newName}`].join("\n"),
    });
    const inflight = { fileId, newName };
    return this.recordPrepare<DriveFileRenamePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.rename",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: { fileId, oldNameLength: existing.name.length, newNameLength: newName.length },
      inflight,
      publicPayload: payload,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileRename(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileRenameExecuteResponse> {
    this.allow("google.drive.file.rename");
    return this.executeMedHighAction<
      { fileId: string; newName: string },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.rename",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.renameFile(accessToken, inflight.fileId, inflight.newName);
        return {
          providerResourceId: updated.id,
          auditDetail: { fileId: updated.id, name: updated.name },
          result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileMove(
    input: DriveFileMoveRequest,
  ): Promise<DriveFileMovePrepareResponse> {
    this.allow("google.drive.file.move");
    const tokens = await this.ensureWriteToken("google.drive.file.move", hasDriveWriteAccess);
    const fileId = stringOr(input.fileId).trim();
    const newParentId = stringOr(input.newParentId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    if (!newParentId) throw new ValidationError("newParentId is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const payload = {
      fileId,
      name: existing.name,
      oldParentIds: existing.parents,
      newParentId,
    };
    const target = `google:drive:file:${fileId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.move",
      riskClass: "medium",
      reversibility: "reversible",
      intent: `Move Drive file "${existing.name}" to folder ${newParentId}.`,
      target,
      payloadPreview: [
        `File: ${existing.name}`,
        `From parents: ${existing.parents.join(", ") || "(root)"}`,
        `To parent: ${newParentId}`,
      ].join("\n"),
    });
    const inflight = {
      fileId,
      addParents: [newParentId],
      removeParents: existing.parents,
    };
    return this.recordPrepare<DriveFileMovePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.move",
      riskClass: "medium",
      reversibility: "reversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        oldParentCount: existing.parents.length,
        newParentId,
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

  async executeDriveFileMove(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileMoveExecuteResponse> {
    this.allow("google.drive.file.move");
    return this.executeMedHighAction<
      { fileId: string; addParents: string[]; removeParents: string[] },
      { fileId: string; name: string; webViewLink: string | null }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.move",
      riskClass: "medium",
      reversibility: "reversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.moveFile(accessToken, inflight.fileId, {
          addParents: inflight.addParents,
          removeParents: inflight.removeParents,
        });
        return {
          providerResourceId: updated.id,
          auditDetail: {
            fileId: updated.id,
            parents: updated.parents,
          },
          result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
        };
      },
    });
  }

  async prepareDriveFileDelete(
    input: DriveFileDeleteRequest,
  ): Promise<DriveFileDeletePrepareResponse> {
    this.allow("google.drive.file.delete");
    const tokens = await this.ensureWriteToken("google.drive.file.delete", hasDriveWriteAccess);
    const fileId = stringOr(input.fileId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    const existing = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const payload = {
      fileId,
      name: existing.name,
      parentIds: existing.parents,
      mimeType: existing.mimeType,
      size: existing.size,
      ownerNote: "Owned by the connected Google account.",
      warning: "drive-trash-not-durable" as const,
    };
    const target = `google:drive:file:${fileId}`;
    const beforeHash = existing.md5Checksum ?? sha256Hex(`drive:size:${existing.size ?? 0}`);
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.file.delete",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `TRASH Drive file "${existing.name}".`,
      target,
      payloadPreview: [
        `Path: ${existing.parents.join(",") || "(root)"}/${existing.name}`,
        `Mime: ${existing.mimeType}`,
        `Size: ${existing.size ?? "unknown"} bytes`,
        "WARNING: Drive trash is not a durable recovery surface for files.",
      ].join("\n"),
    });
    const inflight = { fileId };
    return this.recordPrepare<DriveFileDeletePrepareResponse, typeof inflight>({
      actionClass: "google.drive.file.delete",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        nameLength: existing.name.length,
        size: existing.size,
        beforeContentHash: beforeHash,
      },
      inflight,
      publicPayload: payload,
      beforeHash,
      build: (envelope) => ({
        prepare: envelope,
        payload,
        timestamp: envelope.preparedAt,
      }),
    });
  }

  async executeDriveFileDelete(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileDeleteExecuteResponse> {
    this.allow("google.drive.file.delete");
    return this.executeMedHighAction<{ fileId: string }, { fileId: string }>({
      prepareId,
      approvalId,
      actionClass: "google.drive.file.delete",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight, ctx) => {
        const accessToken = await this.refreshAccessToken();
        const updated = await this.deps.drive.deleteFile(accessToken, inflight.fileId);
        return {
          providerResourceId: updated.id,
          auditDetail: {
            fileId: updated.id,
            beforeContentHash: ctx.beforeHash ?? null,
            trashed: updated.trashed,
          },
          result: { fileId: updated.id },
        };
      },
    });
  }

  // =========================================================================
  // Drive permission modify
  // =========================================================================

  async prepareDrivePermissionModify(
    input: DrivePermissionModifyRequest,
  ): Promise<DrivePermissionModifyPrepareResponse> {
    this.allow("google.drive.permission.modify");
    const tokens = await this.ensureWriteToken(
      "google.drive.permission.modify",
      hasDriveWriteAccess,
    );
    const fileId = stringOr(input.fileId).trim();
    if (!fileId) throw new ValidationError("fileId is required");
    const file = await this.deps.drive.getFile(tokens.accessToken, fileId);
    if (!file) throw new NotFoundError(`Drive file "${fileId}" not found.`);
    const current = await this.deps.drive.listPermissions(tokens.accessToken, fileId);
    const currentById = new Map(current.permissions.map((p) => [p.id, p]));

    const add = (input.add ?? []).map(sanitizePermission);
    const remove = sanitizeStringArray(input.remove);
    const updateRoles = (input.updateRoles ?? []).map((u) => {
      // Boundary validation: routes parse untyped JSON, so re-verify the
      // enum here before the audit + approval chain fires.
      if (!DRIVE_PERMISSION_ROLES.has(u.newRole)) {
        throw new ValidationError(
          `Invalid Drive permission role "${String(u.newRole)}"; must be one of owner|organizer|fileOrganizer|writer|commenter|reader.`,
        );
      }
      return {
        permissionId: stringOr(u.permissionId).trim(),
        newRole: u.newRole,
      };
    });

    const diff: DrivePermissionDiff = {
      added: add.map((p) => ({
        type: p.type,
        role: p.role,
        principal:
          p.type === "anyone"
            ? "anyone"
            : p.type === "domain"
              ? p.domain ?? "(domain)"
              : p.emailAddress ?? "(unknown principal)",
      })),
      removed: remove.map((id) => {
        const existing = currentById.get(id);
        return {
          permissionId: id,
          // ADR-0009 §5: principals removed are recorded by internal
          // opaque id when available. We surface the original
          // emailAddress to the approval card (operator needs it)
          // but the audit log only sees the permission id.
          principal: existing?.emailAddress ?? existing?.domain ?? `permission:${id}`,
          role: existing?.role ?? "(unknown)",
        };
      }),
      roleChanges: updateRoles.map((u) => {
        const existing = currentById.get(u.permissionId);
        return {
          permissionId: u.permissionId,
          principal: existing?.emailAddress ?? existing?.domain ?? `permission:${u.permissionId}`,
          fromRole: existing?.role ?? "(unknown)",
          toRole: u.newRole,
        };
      }),
      linkShareTransition: computeLinkShareTransition(current.permissions, add, remove),
    };

    if (
      diff.added.length === 0 &&
      diff.removed.length === 0 &&
      diff.roleChanges.length === 0
    ) {
      throw new ValidationError("permission modify request must include at least one change");
    }

    const payload = {
      fileId,
      fileName: file.name,
      diff,
    };
    const target = `google:drive:file:${fileId}`;
    const approval = this.deps.approvals.create({
      actionClass: "google.drive.permission.modify",
      riskClass: "high",
      reversibility: "irreversible",
      intent: `Modify Drive ACL on "${file.name}".`,
      target,
      payloadPreview: renderPermissionPreview(file.name, diff),
    });
    const inflight = { fileId, add, remove, updateRoles, sendNotificationEmail: input.sendNotificationEmail };
    return this.recordPrepare<DrivePermissionModifyPrepareResponse, typeof inflight>({
      actionClass: "google.drive.permission.modify",
      riskClass: "high",
      reversibility: "irreversible",
      target,
      approvalId: approval.id,
      auditDetail: {
        fileId,
        // ADR-0009 §5: counts + structural diff. Email addresses for
        // additions are surfaced (the ACL records them anyway).
        added: diff.added.map((a) => ({ type: a.type, role: a.role, principal: a.principal })),
        removedPermissionIds: diff.removed.map((r) => r.permissionId),
        roleChanges: diff.roleChanges.map((r) => ({
          permissionId: r.permissionId,
          fromRole: r.fromRole,
          toRole: r.toRole,
        })),
        linkShareTransition: diff.linkShareTransition,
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

  async executeDrivePermissionModify(
    prepareId: string,
    approvalId: string,
  ): Promise<DrivePermissionModifyExecuteResponse> {
    this.allow("google.drive.permission.modify");
    return this.executeMedHighAction<
      {
        fileId: string;
        add: DrivePermissionInput[];
        remove: string[];
        updateRoles: Array<{ permissionId: string; newRole: DrivePermissionInput["role"] }>;
        sendNotificationEmail: boolean | undefined;
      },
      { fileId: string; permissionCount: number }
    >({
      prepareId,
      approvalId,
      actionClass: "google.drive.permission.modify",
      riskClass: "high",
      reversibility: "irreversible",
      perform: async (inflight) => {
        const accessToken = await this.refreshAccessToken();
        const after = await this.deps.drive.modifyPermissions(accessToken, inflight.fileId, {
          add: inflight.add,
          remove: inflight.remove,
          updateRoles: inflight.updateRoles.map((u) => ({
            permissionId: u.permissionId,
            role: u.newRole,
          })),
          sendNotificationEmail: inflight.sendNotificationEmail,
        });
        return {
          providerResourceId: inflight.fileId,
          auditDetail: {
            fileId: inflight.fileId,
            permissionCount: after.permissions.length,
            addedCount: inflight.add.length,
            removedCount: inflight.remove.length,
            roleChangeCount: inflight.updateRoles.length,
          },
          result: { fileId: inflight.fileId, permissionCount: after.permissions.length },
        };
      },
    });
  }

  // =========================================================================
  // Docs document modify
  // =========================================================================


}
