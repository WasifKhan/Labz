import type {
  ConversationDetailResponse,
  ConversationListResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const conversations = {
  list: () => request<ConversationListResponse>("/api/conversations"),
  detail: (id: string) =>
    request<ConversationDetailResponse>(
      `/api/conversations/${encodeURIComponent(id)}`,
    ),
};
