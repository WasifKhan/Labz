import { randomUUID } from "node:crypto";

import type {
  SocialAccount,
  SocialCapabilityFlags,
  SocialDraft,
  SocialMessage,
  SocialPlatform,
  SocialPost,
} from "@labz/contracts";

import {
  truncate,
  type ProviderPublishResult,
  type SocialProvider,
  type SocialProviderBaseConfig,
} from "./types.js";

/**
 * In-process social provider for local development and tests.
 * Returns clearly-invented fixtures so the UI can exercise the
 * success path without touching a real platform. The service layer
 * labels mock-mode in the rail so it's never confused with real
 * social media.
 */
export class MockSocialProvider implements SocialProvider {
  private published: { id: string; postedAt: string; body: string }[] = [];

  constructor(
    readonly platform: SocialPlatform,
    private readonly cfg: SocialProviderBaseConfig,
  ) {}

  get displayName(): string {
    switch (this.platform) {
      case "instagram":
        return "Instagram (mock)";
      case "x":
        return "X (mock)";
      case "youtube":
        return "YouTube (mock)";
    }
  }

  async describeState() {
    return {
      ok: true,
      note: `Mock ${this.platform} — INVENTED fixtures, never a real account.`,
    };
  }

  capabilities(): SocialCapabilityFlags {
    if (this.platform === "youtube") {
      return {
        canReadPosts: true,
        canReadMessages: false,
        canCreateDraft: true,
        canPublishText: false,
        canPublishImage: false,
        canPublishVideo: true,
        requiresManualAuth: false,
        isConnected: true,
      };
    }
    if (this.platform === "instagram") {
      return {
        canReadPosts: true,
        canReadMessages: false,
        canCreateDraft: true,
        canPublishText: false,
        canPublishImage: true,
        canPublishVideo: true,
        requiresManualAuth: false,
        isConnected: true,
      };
    }
    // x
    return {
      canReadPosts: true,
      canReadMessages: true,
      canCreateDraft: true,
      canPublishText: true,
      canPublishImage: true,
      canPublishVideo: false,
      requiresManualAuth: false,
      isConnected: true,
    };
  }

  async getAccount(): Promise<SocialAccount> {
    const handle = MOCK_HANDLES[this.platform];
    return {
      platform: this.platform,
      handle,
      displayName: "Labeeb Khan",
      profileUrl: `https://${this.platform === "x" ? "x.com" : this.platform + ".com"}/${handle}`,
      followers: MOCK_FOLLOWERS[this.platform],
      following: 188,
      postCount: 142,
      capabilities: this.capabilities(),
      asOf: new Date().toISOString(),
    };
  }

  async getFeed(limit: number): Promise<SocialPost[]> {
    const seeds = MOCK_FEED[this.platform];
    return seeds.slice(0, Math.max(1, Math.min(limit, seeds.length))).map((s) => {
      const { preview, truncated } = truncate(s.body, 200);
      return {
        id: s.id,
        platform: this.platform,
        authorHandle: MOCK_HANDLES[this.platform],
        bodyPreview: preview,
        truncated,
        media: s.media,
        likes: s.likes,
        comments: s.comments,
        shares: s.shares,
        postedAt: s.postedAt,
        url: s.url,
      };
    });
  }

  async getMessages(limit: number): Promise<SocialMessage[]> {
    if (!this.capabilities().canReadMessages) return [];
    const seeds = MOCK_MESSAGES[this.platform];
    return seeds.slice(0, Math.max(1, Math.min(limit, seeds.length)));
  }

  async publish(draft: SocialDraft): Promise<ProviderPublishResult> {
    const id = `mock-pub-${randomUUID()}`;
    this.published.unshift({
      id,
      postedAt: new Date().toISOString(),
      body: draft.body,
    });
    return {
      providerPostId: id,
      state: "published",
      reason: `Mock ${this.platform} accepted the draft; no real post was created.`,
    };
  }
}

const MOCK_HANDLES: Record<SocialPlatform, string> = {
  instagram: "labeeb.builds",
  x: "labeebkhan",
  youtube: "@labeebbuilds",
};

const MOCK_FOLLOWERS: Record<SocialPlatform, number> = {
  instagram: 2104,
  x: 871,
  youtube: 462,
};

const MOCK_FEED: Record<
  SocialPlatform,
  Array<{
    id: string;
    body: string;
    media: SocialPost["media"];
    likes: number;
    comments: number;
    shares: number | null;
    postedAt: string;
    url: string;
  }>
> = {
  instagram: [
    {
      id: "ig-1",
      body: "Morning espresso + a new sketch on the agent dock. The orb finally feels alive.",
      media: [
        { kind: "image", url: "https://example.com/mock-ig-1.jpg", altText: "Sketchbook" },
      ],
      likes: 84,
      comments: 6,
      shares: null,
      postedAt: hoursAgo(6),
      url: "https://instagram.com/p/mock-ig-1",
    },
    {
      id: "ig-2",
      body: "Trail run, 5.4k, fog rolling over the lake.",
      media: [
        { kind: "image", url: "https://example.com/mock-ig-2.jpg", altText: "Foggy lake" },
      ],
      likes: 132,
      comments: 11,
      shares: null,
      postedAt: hoursAgo(28),
      url: "https://instagram.com/p/mock-ig-2",
    },
  ],
  x: [
    {
      id: "x-1",
      body: "We don't need more chat surfaces. We need an operating system that *actually* knows you.",
      media: [],
      likes: 312,
      comments: 21,
      shares: 47,
      postedAt: hoursAgo(2),
      url: "https://x.com/labeebkhan/status/mock-1",
    },
    {
      id: "x-2",
      body: "Shipped: a cleaner Labz dashboard pass. Personal context, approvals, and audit trails are finally lining up.",
      media: [],
      likes: 91,
      comments: 4,
      shares: 12,
      postedAt: hoursAgo(20),
      url: "https://x.com/labeebkhan/status/mock-2",
    },
  ],
  youtube: [
    {
      id: "yt-1",
      body: "Building Labz #03 — the focus panel.",
      media: [
        { kind: "video", url: "https://youtu.be/mock-yt-1", altText: "Thumbnail" },
      ],
      likes: 218,
      comments: 19,
      shares: null,
      postedAt: hoursAgo(40),
      url: "https://youtu.be/mock-yt-1",
    },
  ],
};

const MOCK_MESSAGES: Record<SocialPlatform, SocialMessage[]> = {
  instagram: [],
  x: [
    {
      id: "x-dm-1",
      platform: "x",
      fromHandle: "sara_recruits",
      bodyPreview: "Hey! Saw your Labz post — would love to grab 20 min this week.",
      truncated: false,
      receivedAt: hoursAgo(4),
      read: false,
    },
    {
      id: "x-dm-2",
      platform: "x",
      fromHandle: "agentlab",
      bodyPreview: "Open to talking about our agent-runtime role? No pressure.",
      truncated: false,
      receivedAt: hoursAgo(22),
      read: true,
    },
  ],
  youtube: [],
};

function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 60 * 60_000).toISOString();
}
