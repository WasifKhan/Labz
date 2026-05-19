import type {
  DriveFileDetailResponse,
  DriveFilePreviewResponse,
  DriveSnippetsResponse,
} from "@labz/contracts";

import { GoogleCalendarReadService } from "./calendar-read.js";
import {
  driveRecent,
  findResumeCandidates,
  listAllDriveFilesForMemory,
  listFolderFilesForMemory,
} from "./drive-read/_list-metadata.js";
import {
  driveFileContent,
  driveFileDetail,
  driveFilePreview,
  fetchDriveTextForMemory,
} from "./drive-read/_content-preview.js";

/**
 * Google Drive read surface (ADR-0004 / ADR-0028). This file is a
 * shell that owns the inheritance chain
 * (`extends GoogleCalendarReadService`). The actual method bodies
 * live in `drive-read/_list-metadata.ts` (folder/all listings,
 * resume detection, recent-files snippet) and
 * `drive-read/_content-preview.ts` (text preview, byte stream,
 * file-detail read, memory-sync helper) per the locked
 * decomposition plan.
 *
 * Audit, authorize, and scope-check call sites are pinned inside
 * those submodules at the same control-flow positions as the
 * pre-refactor inline methods.
 */
export class GoogleDriveReadService extends GoogleCalendarReadService {
  findResumeCandidates(
    hint: string,
    limit?: number,
  ): Promise<{
    items: { id: string; name: string; mimeType: string; webViewLink: string | null; modifiedAt: string }[];
    note: string;
    attempted: boolean;
  }> {
    return findResumeCandidates(this, hint, limit);
  }

  listFolderFilesForMemory(
    folderId: string,
    limit: number,
  ): Promise<
    | { state: "ok"; items: Array<{ id: string; name: string; mimeType: string; modifiedAt: string }> }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    return listFolderFilesForMemory(this, folderId, limit);
  }

  listAllDriveFilesForMemory(): Promise<
    | {
        state: "ok";
        items: Array<{
          id: string;
          name: string;
          mimeType: string;
          modifiedAt: string;
          parents: string[];
          isFolder: boolean;
        }>;
      }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    return listAllDriveFilesForMemory(this);
  }

  fetchDriveTextForMemory(
    fileId: string,
    mimeType: string,
    capBytes: number,
  ): Promise<{ text: string; truncated: boolean; byteSize: number } | null> {
    return fetchDriveTextForMemory(this, fileId, mimeType, capBytes);
  }

  driveRecent(limit?: number): Promise<DriveSnippetsResponse> {
    return driveRecent(this, limit);
  }

  driveFilePreview(id: string): Promise<DriveFilePreviewResponse> {
    return driveFilePreview(this, id);
  }

  driveFileContent(id: string): ReturnType<typeof driveFileContent> {
    return driveFileContent(this, id);
  }

  driveFileDetail(id: string): Promise<DriveFileDetailResponse> {
    return driveFileDetail(this, id);
  }
}
