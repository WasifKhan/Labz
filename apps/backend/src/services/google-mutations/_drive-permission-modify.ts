import type {
  DrivePermissionDiff,
  DrivePermissionModifyExecuteResponse,
  DrivePermissionModifyPrepareResponse,
  DrivePermissionModifyRequest,
} from "@labz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";
import {
  hasDriveWriteAccess,
  type DrivePermissionInput,
} from "../../providers/google/index.js";

import type { GoogleMutationsBase } from "./_base.js";
import {
  DRIVE_PERMISSION_ROLES,
  computeLinkShareTransition,
  renderPermissionPreview,
  sanitizePermission,
} from "./_drive-helpers.js";
import { sanitizeStringArray, stringOr } from "./_shared-helpers.js";

/**
 * Drive permission-modify (ACL) — ADR-0009 §5 high-risk path. Extracted
 * from `drive-permissions.ts` per the locked decomposition plan.
 *
 * Audit, approval, and authorization call sites stay byte-for-byte in
 * the same control-flow position as the pre-refactor inline method.
 */

export async function prepareDrivePermissionModify(
  self: GoogleMutationsBase,
  input: DrivePermissionModifyRequest,
): Promise<DrivePermissionModifyPrepareResponse> {
  self.allow("google.drive.permission.modify");
  const tokens = await self.ensureWriteToken(
    "google.drive.permission.modify",
    hasDriveWriteAccess,
  );
  const fileId = stringOr(input.fileId).trim();
  if (!fileId) throw new ValidationError("fileId is required");
  const file = await self.deps.drive.getFile(tokens.accessToken, fileId);
  if (!file) throw new NotFoundError(`Drive file "${fileId}" not found.`);
  const current = await self.deps.drive.listPermissions(tokens.accessToken, fileId);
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
  const approval = self.deps.approvals.create({
    actionClass: "google.drive.permission.modify",
    riskClass: "high",
    reversibility: "irreversible",
    intent: `Modify Drive ACL on "${file.name}".`,
    target,
    payloadPreview: renderPermissionPreview(file.name, diff),
  });
  const inflight = { fileId, add, remove, updateRoles, sendNotificationEmail: input.sendNotificationEmail };
  return self.recordPrepare<DrivePermissionModifyPrepareResponse, typeof inflight>({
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

export async function executeDrivePermissionModify(
  self: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<DrivePermissionModifyExecuteResponse> {
  self.allow("google.drive.permission.modify");
  return self.executeMedHighAction<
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
      const accessToken = await self.refreshAccessToken();
      const after = await self.deps.drive.modifyPermissions(accessToken, inflight.fileId, {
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
