import type {
  DriveTruthSyncResponse,
  MemoryDeleteResponse,
  MemoryListResponse,
  MemoryUpsertRequest,
  MemoryUpsertResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const memory = {
  list: () => request<MemoryListResponse>("/api/memory"),
  upsert: (body: MemoryUpsertRequest) =>
    request<MemoryUpsertResponse>("/api/memory", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  delete: (id: string) =>
    request<MemoryDeleteResponse>(`/api/memory/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  syncDrive: () =>
    request<DriveTruthSyncResponse>("/api/memory/sync-drive", {
      method: "POST",
    }),
};
