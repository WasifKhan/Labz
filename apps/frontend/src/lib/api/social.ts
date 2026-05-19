import type {
  CreateSocialDraftRequest,
  CreateSocialDraftResponse,
  PublishResult,
  SocialAccountsResponse,
  SocialDraftsResponse,
  SocialFeedResponse,
  SocialMessagesResponse,
  SocialProviderStatusResponse,
  SocialSummaryResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const social = {
  summary: () => request<SocialSummaryResponse>("/api/social/summary"),
  statuses: () =>
    request<SocialProviderStatusResponse>("/api/social/provider-status"),
  accounts: () => request<SocialAccountsResponse>("/api/social/accounts"),
  feed: (limit?: number) =>
    request<SocialFeedResponse>(
      `/api/social/feed${limit ? `?limit=${limit}` : ""}`,
    ),
  messages: (limit?: number) =>
    request<SocialMessagesResponse>(
      `/api/social/messages${limit ? `?limit=${limit}` : ""}`,
    ),
  drafts: () => request<SocialDraftsResponse>("/api/social/drafts"),
  createDraft: (body: CreateSocialDraftRequest) =>
    request<CreateSocialDraftResponse>("/api/social/drafts", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  publish: (draftId: string) =>
    request<PublishResult>("/api/social/publish", {
      method: "POST",
      body: JSON.stringify({ draftId }),
    }),
};
