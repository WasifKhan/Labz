import type {
  DeleteUserPreferenceResponse,
  SetUserPreferenceRequest,
  SetUserPreferenceResponse,
  UserPreferencesResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const preferences = {
  list: () => request<UserPreferencesResponse>("/api/preferences"),
  set: (key: string, body: SetUserPreferenceRequest) =>
    request<SetUserPreferenceResponse>(
      `/api/preferences/${encodeURIComponent(key)}`,
      { method: "PUT", body: JSON.stringify(body) },
    ),
  delete: (key: string) =>
    request<DeleteUserPreferenceResponse>(
      `/api/preferences/${encodeURIComponent(key)}`,
      { method: "DELETE" },
    ),
};
