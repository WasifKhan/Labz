import type {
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
} from "@labz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";
import { hasDriveWriteAccess } from "../../providers/google/index.js";

import type { GoogleMutationsBase } from "./_base.js";
import { decodeBody } from "./_gmail-helpers.js";
import { sha256Hex, sha256HexBytes, stringOr } from "./_shared-helpers.js";

/**
 * Drive file CRUD operations (create / update-content / rename / move /
 * delete) extracted from `drive-permissions.ts` per the locked
 * decomposition plan. Each function delegates to the shell class
 * (`GoogleDrivePermissionsMutationService`) for shared state
 * (`deps`, `recordPrepare`, `executeMedHighAction`, …) via the
 * widened public surface on `GoogleMutationsBase`.
 *
 * Audit, approval, and authorization call sites stay in their
 * exact control-flow position relative to the surrounding
 * try/catch — the pre-refactor shape is preserved byte-for-byte.
 */

export async function prepareDriveFileCreate(
  self: GoogleMutationsBase,
  input: DriveFileCreateRequest,
): Promise<DriveFileCreatePrepareResponse> {
  self.allow("google.drive.file.create");
  await self.ensureWriteToken("google.drive.file.create", hasDriveWriteAccess);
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
  const approval = self.deps.approvals.create({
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
  return self.recordPrepare<DriveFileCreatePrepareResponse, typeof inflight>({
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

export async function executeDriveFileCreate(
  self: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<DriveFileCreateExecuteResponse> {
  self.allow("google.drive.file.create");
  return self.executeMedHighAction<
    { name: string; mimeType: string; parents: string[] | undefined; bytes: Buffer | null },
    { fileId: string; name: string; webViewLink: string | null }
  >({
    prepareId,
    approvalId,
    actionClass: "google.drive.file.create",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight, ctx) => {
      const accessToken = await self.refreshAccessToken();
      const created = await self.deps.drive.createFile(accessToken, {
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

export async function prepareDriveFileUpdateContent(
  self: GoogleMutationsBase,
  input: DriveFileUpdateContentRequest,
): Promise<DriveFileUpdateContentPrepareResponse> {
  self.allow("google.drive.file.update-content");
  const tokens = await self.ensureWriteToken(
    "google.drive.file.update-content",
    hasDriveWriteAccess,
  );
  const fileId = stringOr(input.fileId).trim();
  if (!fileId) throw new ValidationError("fileId is required");
  const mimeType = stringOr(input.mimeType).trim();
  if (!mimeType) throw new ValidationError("mimeType is required");
  const existing = await self.deps.drive.getFile(tokens.accessToken, fileId);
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
  const approval = self.deps.approvals.create({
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
  return self.recordPrepare<DriveFileUpdateContentPrepareResponse, typeof inflight>({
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

export async function executeDriveFileUpdateContent(
  self: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<DriveFileUpdateContentExecuteResponse> {
  self.allow("google.drive.file.update-content");
  return self.executeMedHighAction<
    { fileId: string; mimeType: string; bytes: Buffer | null },
    { fileId: string; name: string; webViewLink: string | null }
  >({
    prepareId,
    approvalId,
    actionClass: "google.drive.file.update-content",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight, ctx) => {
      const accessToken = await self.refreshAccessToken();
      const updated = await self.deps.drive.updateFileContent(accessToken, inflight.fileId, {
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

export async function prepareDriveFileRename(
  self: GoogleMutationsBase,
  input: DriveFileRenameRequest,
): Promise<DriveFileRenamePrepareResponse> {
  self.allow("google.drive.file.rename");
  const tokens = await self.ensureWriteToken("google.drive.file.rename", hasDriveWriteAccess);
  const fileId = stringOr(input.fileId).trim();
  const newName = stringOr(input.newName).trim();
  if (!fileId) throw new ValidationError("fileId is required");
  if (!newName) throw new ValidationError("newName is required");
  const existing = await self.deps.drive.getFile(tokens.accessToken, fileId);
  if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
  if (existing.name === newName) {
    throw new ValidationError("newName is identical to current name");
  }
  const payload = { fileId, oldName: existing.name, newName };
  const target = `google:drive:file:${fileId}`;
  const approval = self.deps.approvals.create({
    actionClass: "google.drive.file.rename",
    riskClass: "medium",
    reversibility: "reversible",
    intent: `Rename Drive file "${existing.name}" → "${newName}".`,
    target,
    payloadPreview: [`Old: ${existing.name}`, `New: ${newName}`].join("\n"),
  });
  const inflight = { fileId, newName };
  return self.recordPrepare<DriveFileRenamePrepareResponse, typeof inflight>({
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

export async function executeDriveFileRename(
  self: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<DriveFileRenameExecuteResponse> {
  self.allow("google.drive.file.rename");
  return self.executeMedHighAction<
    { fileId: string; newName: string },
    { fileId: string; name: string; webViewLink: string | null }
  >({
    prepareId,
    approvalId,
    actionClass: "google.drive.file.rename",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight) => {
      const accessToken = await self.refreshAccessToken();
      const updated = await self.deps.drive.renameFile(accessToken, inflight.fileId, inflight.newName);
      return {
        providerResourceId: updated.id,
        auditDetail: { fileId: updated.id, name: updated.name },
        result: { fileId: updated.id, name: updated.name, webViewLink: updated.webViewLink },
      };
    },
  });
}

export async function prepareDriveFileMove(
  self: GoogleMutationsBase,
  input: DriveFileMoveRequest,
): Promise<DriveFileMovePrepareResponse> {
  self.allow("google.drive.file.move");
  const tokens = await self.ensureWriteToken("google.drive.file.move", hasDriveWriteAccess);
  const fileId = stringOr(input.fileId).trim();
  const newParentId = stringOr(input.newParentId).trim();
  if (!fileId) throw new ValidationError("fileId is required");
  if (!newParentId) throw new ValidationError("newParentId is required");
  const existing = await self.deps.drive.getFile(tokens.accessToken, fileId);
  if (!existing) throw new NotFoundError(`Drive file "${fileId}" not found.`);
  const payload = {
    fileId,
    name: existing.name,
    oldParentIds: existing.parents,
    newParentId,
  };
  const target = `google:drive:file:${fileId}`;
  const approval = self.deps.approvals.create({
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
  return self.recordPrepare<DriveFileMovePrepareResponse, typeof inflight>({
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

export async function executeDriveFileMove(
  self: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<DriveFileMoveExecuteResponse> {
  self.allow("google.drive.file.move");
  return self.executeMedHighAction<
    { fileId: string; addParents: string[]; removeParents: string[] },
    { fileId: string; name: string; webViewLink: string | null }
  >({
    prepareId,
    approvalId,
    actionClass: "google.drive.file.move",
    riskClass: "medium",
    reversibility: "reversible",
    perform: async (inflight) => {
      const accessToken = await self.refreshAccessToken();
      const updated = await self.deps.drive.moveFile(accessToken, inflight.fileId, {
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

export async function prepareDriveFileDelete(
  self: GoogleMutationsBase,
  input: DriveFileDeleteRequest,
): Promise<DriveFileDeletePrepareResponse> {
  self.allow("google.drive.file.delete");
  const tokens = await self.ensureWriteToken("google.drive.file.delete", hasDriveWriteAccess);
  const fileId = stringOr(input.fileId).trim();
  if (!fileId) throw new ValidationError("fileId is required");
  const existing = await self.deps.drive.getFile(tokens.accessToken, fileId);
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
  const approval = self.deps.approvals.create({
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
  return self.recordPrepare<DriveFileDeletePrepareResponse, typeof inflight>({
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

export async function executeDriveFileDelete(
  self: GoogleMutationsBase,
  prepareId: string,
  approvalId: string,
): Promise<DriveFileDeleteExecuteResponse> {
  self.allow("google.drive.file.delete");
  return self.executeMedHighAction<{ fileId: string }, { fileId: string }>({
    prepareId,
    approvalId,
    actionClass: "google.drive.file.delete",
    riskClass: "high",
    reversibility: "irreversible",
    perform: async (inflight, ctx) => {
      const accessToken = await self.refreshAccessToken();
      const updated = await self.deps.drive.deleteFile(accessToken, inflight.fileId);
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
