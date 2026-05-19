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
  DrivePermissionModifyExecuteResponse,
  DrivePermissionModifyPrepareResponse,
  DrivePermissionModifyRequest,
} from "@labz/contracts";

import { GoogleCalendarMutationsService } from "./calendar-mutations.js";
import {
  executeDriveFileCreate,
  executeDriveFileDelete,
  executeDriveFileMove,
  executeDriveFileRename,
  executeDriveFileUpdateContent,
  prepareDriveFileCreate,
  prepareDriveFileDelete,
  prepareDriveFileMove,
  prepareDriveFileRename,
  prepareDriveFileUpdateContent,
} from "./_drive-file-crud.js";
import {
  executeDrivePermissionModify,
  prepareDrivePermissionModify,
} from "./_drive-permission-modify.js";

export type { GoogleMutationsDependencies } from "./_base.js";

/**
 * Google Drive mutation service — ADR-0009 §5.
 *
 * This file is a shell that owns the inheritance chain
 * (`extends GoogleCalendarMutationsService`). The actual method
 * bodies live in `_drive-file-crud.ts` (file CRUD) and
 * `_drive-permission-modify.ts` (ACL) per the locked decomposition
 * plan. Audit, approval, and authorization call sites are pinned
 * inside those modules at the same control-flow positions as the
 * pre-refactor inline class.
 */
export class GoogleDrivePermissionsMutationService extends GoogleCalendarMutationsService {
  prepareDriveFileCreate(input: DriveFileCreateRequest): Promise<DriveFileCreatePrepareResponse> {
    return prepareDriveFileCreate(this, input);
  }

  executeDriveFileCreate(prepareId: string, approvalId: string): Promise<DriveFileCreateExecuteResponse> {
    return executeDriveFileCreate(this, prepareId, approvalId);
  }

  prepareDriveFileUpdateContent(
    input: DriveFileUpdateContentRequest,
  ): Promise<DriveFileUpdateContentPrepareResponse> {
    return prepareDriveFileUpdateContent(this, input);
  }

  executeDriveFileUpdateContent(
    prepareId: string,
    approvalId: string,
  ): Promise<DriveFileUpdateContentExecuteResponse> {
    return executeDriveFileUpdateContent(this, prepareId, approvalId);
  }

  prepareDriveFileRename(input: DriveFileRenameRequest): Promise<DriveFileRenamePrepareResponse> {
    return prepareDriveFileRename(this, input);
  }

  executeDriveFileRename(prepareId: string, approvalId: string): Promise<DriveFileRenameExecuteResponse> {
    return executeDriveFileRename(this, prepareId, approvalId);
  }

  prepareDriveFileMove(input: DriveFileMoveRequest): Promise<DriveFileMovePrepareResponse> {
    return prepareDriveFileMove(this, input);
  }

  executeDriveFileMove(prepareId: string, approvalId: string): Promise<DriveFileMoveExecuteResponse> {
    return executeDriveFileMove(this, prepareId, approvalId);
  }

  prepareDriveFileDelete(input: DriveFileDeleteRequest): Promise<DriveFileDeletePrepareResponse> {
    return prepareDriveFileDelete(this, input);
  }

  executeDriveFileDelete(prepareId: string, approvalId: string): Promise<DriveFileDeleteExecuteResponse> {
    return executeDriveFileDelete(this, prepareId, approvalId);
  }

  prepareDrivePermissionModify(
    input: DrivePermissionModifyRequest,
  ): Promise<DrivePermissionModifyPrepareResponse> {
    return prepareDrivePermissionModify(this, input);
  }

  executeDrivePermissionModify(
    prepareId: string,
    approvalId: string,
  ): Promise<DrivePermissionModifyExecuteResponse> {
    return executeDrivePermissionModify(this, prepareId, approvalId);
  }
}
