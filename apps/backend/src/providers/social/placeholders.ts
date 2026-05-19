import type {
  SocialAccount,
  SocialCapabilityFlags,
  SocialDraft,
  SocialMessage,
  SocialPlatform,
  SocialPost,
} from "@labz/contracts";

import type {
  OAuthSocialProviderConfig,
  ProviderPublishResult,
  SocialProvider,
} from "./types.js";

/**
 * Real-provider placeholders for Instagram, X, and YouTube. Each
 * satisfies the `SocialProvider` interface so the service layer can
 * swap to them once Labeeb authorises the integration. Until then:
 *
 *   - `describeState` reports the missing-credential state with the
 *     env var to set.
 *   - All read methods return empty results.
 *   - `publish` returns `state: "blocked"` and never makes an
 *     unauthorised network call.
 *
 * Concrete wire formats are intentionally deferred — adding live
 * publishes without an ADR violates root CLAUDE.md §12.
 */

abstract class StubSocialProvider implements SocialProvider {
  abstract readonly platform: SocialPlatform;
  abstract readonly displayName: string;
  abstract envHint(): string;

  constructor(protected readonly cfg: OAuthSocialProviderConfig) {}

  configured(): boolean {
    return Boolean(this.cfg.clientId && this.cfg.clientSecret);
  }

  async describeState() {
    const configured = this.configured();
    return {
      ok: false,
      note: configured
        ? `${this.displayName} credentials present; OAuth + publish flow not implemented in this slice.`
        : this.envHint(),
    };
  }

  capabilities(): SocialCapabilityFlags {
    const isConnected = false;
    return {
      canReadPosts: false,
      canReadMessages: false,
      canCreateDraft: true,
      canPublishText: false,
      canPublishImage: false,
      canPublishVideo: false,
      requiresManualAuth: !this.configured(),
      isConnected,
    };
  }

  async getAccount(): Promise<SocialAccount | null> {
    return null;
  }

  async getFeed(_limit: number): Promise<SocialPost[]> {
    return [];
  }

  async getMessages(_limit: number): Promise<SocialMessage[]> {
    return [];
  }

  async publish(_draft: SocialDraft): Promise<ProviderPublishResult> {
    return {
      providerPostId: null,
      state: "blocked",
      reason: `${this.displayName} publish is not yet authorised. Add the ADR + approval gate to unblock.`,
    };
  }
}

export class InstagramProvider extends StubSocialProvider {
  readonly platform = "instagram" as const;
  readonly displayName = "Instagram";
  envHint(): string {
    return "Set INSTAGRAM_CLIENT_ID and INSTAGRAM_CLIENT_SECRET to enable Instagram.";
  }
}

export class XProvider extends StubSocialProvider {
  readonly platform = "x" as const;
  readonly displayName = "X";
  envHint(): string {
    return "Set X_CLIENT_ID and X_CLIENT_SECRET to enable X.";
  }
}

export class YouTubeProvider extends StubSocialProvider {
  readonly platform = "youtube" as const;
  readonly displayName = "YouTube";
  envHint(): string {
    return "Set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET to enable YouTube.";
  }
}
