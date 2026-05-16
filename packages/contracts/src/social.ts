// ---------- Social media ----------------------------------------------
//
// Read + draft + publish for Instagram, X, and YouTube via their
// official APIs. Publishing is split from drafting: a draft is
// authored locally; a UI-driven publish click invokes the provider.
// No scraping, no automated logins, no private-message access via
// unsupported channels.

export type SocialPlatform = "instagram" | "x" | "youtube";

export interface SocialCapabilityFlags {
  canReadPosts: boolean;
  canReadMessages: boolean;
  canCreateDraft: boolean;
  canPublishText: boolean;
  canPublishImage: boolean;
  canPublishVideo: boolean;
  /** True until the operator completes the per-platform handshake. */
  requiresManualAuth: boolean;
  isConnected: boolean;
}

export interface SocialAccount {
  platform: SocialPlatform;
  handle: string;
  displayName: string | null;
  profileUrl: string | null;
  followers: number | null;
  following: number | null;
  postCount: number | null;
  capabilities: SocialCapabilityFlags;
  asOf: string;
}

export interface SocialMediaAsset {
  kind: "image" | "video";
  url: string;
  altText: string | null;
}

export interface SocialPost {
  id: string;
  platform: SocialPlatform;
  authorHandle: string;
  bodyPreview: string;
  truncated: boolean;
  media: SocialMediaAsset[];
  likes: number | null;
  comments: number | null;
  shares: number | null;
  postedAt: string;
  url: string;
}

export interface SocialMessage {
  id: string;
  platform: SocialPlatform;
  fromHandle: string;
  bodyPreview: string;
  truncated: boolean;
  receivedAt: string;
  read: boolean | null;
}

export interface SocialDraft {
  id: string;
  platform: SocialPlatform;
  body: string;
  assetUrls: string[];
  createdAt: string;
  updatedAt: string;
  published: boolean;
  publishedPostId: string | null;
}

export interface SocialProviderStatus {
  platform: SocialPlatform;
  displayName: string;
  capabilities: SocialCapabilityFlags;
  note: string;
  account: SocialAccount | null;
  lastSyncAt: string | null;
}

export interface SocialSummary {
  platform: SocialPlatform;
  handle: string | null;
  /** Top callout — newest post or message. */
  highlight: string | null;
  followers: number | null;
  unreadMessages: number | null;
  isConnected: boolean;
}

export interface SocialSummaryResponse {
  summaries: SocialSummary[];
  /** Per-platform full status (for the detail header). */
  statuses: SocialProviderStatus[];
  timestamp: string;
}

export interface SocialAccountsResponse {
  accounts: SocialAccount[];
  timestamp: string;
}

export interface SocialFeedResponse {
  posts: SocialPost[];
  timestamp: string;
}

export interface SocialMessagesResponse {
  messages: SocialMessage[];
  timestamp: string;
}

export interface CreateSocialDraftRequest {
  platform: SocialPlatform;
  body: string;
  assetUrls?: string[];
}

export interface CreateSocialDraftResponse {
  draft: SocialDraft;
  auditId: string;
  timestamp: string;
}

export interface SocialDraftsResponse {
  drafts: SocialDraft[];
  timestamp: string;
}

export interface PublishRequest {
  draftId: string;
}

export interface PublishResult {
  draft: SocialDraft;
  providerPostId: string | null;
  state: "published" | "queued" | "failed" | "blocked";
  reason: string;
  auditId: string;
  timestamp: string;
}

export interface SocialProviderStatusResponse {
  statuses: SocialProviderStatus[];
  timestamp: string;
}

