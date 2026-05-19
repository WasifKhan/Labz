import type {
  SocialAccount,
  SocialCapabilityFlags,
  SocialDraft,
  SocialMessage,
  SocialPlatform,
  SocialPost,
  SocialProviderStatus,
} from "@labz/contracts";

/**
 * Common interface implemented by every social provider (Instagram,
 * X, YouTube, mock). The backend never reaches into provider HTTP
 * details — it goes through `services/social.ts`, which owns audit,
 * permissioning, and the draft store.
 *
 * Hard rules implementers MUST honour (root CLAUDE.md §5, §12):
 *
 * 1. **Official APIs only.** Implementations MUST NOT scrape,
 *    automate logins, or use undocumented endpoints.
 * 2. **No silent publishes.** The `publish` method runs only when
 *    the service layer has just received an explicit user click;
 *    background workers MUST NOT call it.
 * 3. **Capability-honest.** `capabilities()` reports what the API
 *    can actually do today. The UI hides actions the platform
 *    doesn't expose so we never claim a feature we can't deliver.
 * 4. **Output minimisation.** Posts and messages are truncated;
 *    raw media bytes never flow upward — only the platform URL.
 */
export interface SocialProvider {
  readonly platform: SocialPlatform;
  readonly displayName: string;

  describeState(): Promise<{ ok: boolean; note: string }>;
  capabilities(): SocialCapabilityFlags;
  getAccount(): Promise<SocialAccount | null>;
  getFeed(limit: number): Promise<SocialPost[]>;
  getMessages(limit: number): Promise<SocialMessage[]>;
  /**
   * Publish a finalised draft. Implementations MUST return a clear
   * `state: "blocked"` if publishing is not yet authorised; they
   * MUST NOT make an unauthorised live call.
   */
  publish(draft: SocialDraft): Promise<ProviderPublishResult>;
}

export interface ProviderPublishResult {
  /** Provider-side post id when the publish succeeded. */
  providerPostId: string | null;
  state: "published" | "queued" | "failed" | "blocked";
  reason: string;
}

export interface SocialProviderBaseConfig {
  /** Per-request timeout in ms. */
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export interface OAuthSocialProviderConfig extends SocialProviderBaseConfig {
  clientId: string | null;
  clientSecret: string | null;
  /** Access token resolved out of band. Treated as a secret. */
  accessToken: string | null;
}

/**
 * Truncate a body / caption for previewing. Most platforms allow
 * long posts; we render a short preview in the rail and the detail
 * panel renders the full body.
 */
export function truncate(
  raw: string,
  cap = 200,
): { preview: string; truncated: boolean } {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= cap) return { preview: collapsed, truncated: false };
  return { preview: `${collapsed.slice(0, cap - 1)}…`, truncated: true };
}

/**
 * Build a default `SocialProviderStatus` from primitive parts. Used
 * by every provider's `describeState` callers so the shape stays
 * consistent.
 */
export function buildStatus(
  platform: SocialPlatform,
  displayName: string,
  caps: SocialCapabilityFlags,
  note: string,
  account: SocialAccount | null,
  lastSyncAt: string | null,
): SocialProviderStatus {
  return { platform, displayName, capabilities: caps, note, account, lastSyncAt };
}
