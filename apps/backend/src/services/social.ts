import { randomUUID } from "node:crypto";

import type {
  CreateSocialDraftRequest,
  CreateSocialDraftResponse,
  PublishResult,
  SocialAccountsResponse,
  SocialDraft,
  SocialDraftsResponse,
  SocialFeedResponse,
  SocialMessagesResponse,
  SocialPlatform,
  SocialProviderStatus,
  SocialProviderStatusResponse,
  SocialSummary,
  SocialSummaryResponse,
} from "@labz/contracts";

import type { AppConfig } from "../config.js";
import { AppError, ForbiddenError } from "../errors.js";
import {
  InstagramProvider,
  MockSocialProvider,
  XProvider,
  YouTubeProvider,
  type SocialProvider,
} from "../providers/social/index.js";
import { resolveProvider } from "../providers/registry.js";

import type { AuditLog } from "./audit.js";
import { assertAllow, auditAction } from "./permissions.js";

const PLATFORMS: SocialPlatform[] = ["instagram", "x", "youtube"];
const DRAFT_BODY_HARD_CAP = 5000;

/**
 * Social media integration service.
 *
 *   1. Holds one provider per platform (mock or real placeholder).
 *   2. Authorizes and audits every call. `social.draft.create` is
 *      low-risk; `social.publish` is medium-risk.
 *   3. Owns the in-memory draft store. Drafts are scoped to the
 *      process for this slice; durable persistence lands when the
 *      Personal Context agent owns the social-memory layer.
 *   4. Splits "draft" from "publish" — publishing always requires
 *      an explicit UI click against a draft id.
 */
export class SocialService {
  private readonly providers: Map<SocialPlatform, SocialProvider> = new Map();
  private readonly drafts: Map<string, SocialDraft> = new Map();
  private lastSyncAt: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    overrides: { providers?: Partial<Record<SocialPlatform, SocialProvider>> } = {},
  ) {
    for (const platform of PLATFORMS) {
      const overridden = overrides.providers?.[platform];
      if (overridden) {
        this.providers.set(platform, overridden);
        continue;
      }
      this.providers.set(platform, this.buildProvider(platform));
    }
  }

  private buildProvider(platform: SocialPlatform): SocialProvider {
    // Tolerate test fixtures that pre-date the social config section.
    const social = this.config.social ?? {
      mockProviders: new Set<SocialPlatform>(),
      timeoutMs: 10_000,
      instagram: { configured: false, clientId: null, clientSecret: null, accessToken: null },
      x: { configured: false, clientId: null, clientSecret: null, accessToken: null },
      youtube: { configured: false, clientId: null, clientSecret: null, accessToken: null },
    };
    const base = { timeoutMs: social.timeoutMs };
    // The mock-set flag overrides the platform discriminator — when a
    // platform is in `mockProviders`, the resolver picks the `mock`
    // builder rather than the real-vendor one.
    const selected: SocialPlatform | "mock" = social.mockProviders.has(platform)
      ? "mock"
      : platform;
    const resolved = resolveProvider<SocialProvider, SocialPlatform | "mock">({
      selected,
      builders: {
        mock: () => new MockSocialProvider(platform, base),
        instagram: () =>
          new InstagramProvider({
            ...base,
            clientId: social.instagram.clientId,
            clientSecret: social.instagram.clientSecret,
            accessToken: social.instagram.accessToken,
          }),
        x: () =>
          new XProvider({
            ...base,
            clientId: social.x.clientId,
            clientSecret: social.x.clientSecret,
            accessToken: social.x.accessToken,
          }),
        youtube: () =>
          new YouTubeProvider({
            ...base,
            clientId: social.youtube.clientId,
            clientSecret: social.youtube.clientSecret,
            accessToken: social.youtube.accessToken,
          }),
      },
    });
    // Every platform has a registered real-vendor builder, and the
    // `mock` builder always returns a fresh `MockSocialProvider`, so
    // the resolver result is never null here. The non-null assertion
    // keeps the existing public contract (`buildProvider` returns a
    // non-null `SocialProvider`) without weakening the type.
    return resolved as SocialProvider;
  }

  // ---- Status ---------------------------------------------------------

  async statuses(): Promise<SocialProviderStatusResponse> {
    this.allow("social.status.read");
    const statuses = await Promise.all(
      PLATFORMS.map((p) => this.describeProviderStatus(p)),
    );
    return { statuses, timestamp: now() };
  }

  async summary(): Promise<SocialSummaryResponse> {
    this.allow("social.summary.read");
    const statuses = await Promise.all(
      PLATFORMS.map((p) => this.describeProviderStatus(p)),
    );
    const summaries: SocialSummary[] = [];
    for (const status of statuses) {
      const provider = this.providers.get(status.platform);
      if (!provider) continue;
      let highlight: string | null = null;
      let unread: number | null = null;
      try {
        const feed = await provider.getFeed(1);
        const first = feed[0];
        if (first) {
          highlight = first.bodyPreview;
        }
      } catch {
        // Highlight is optional.
      }
      if (status.capabilities.canReadMessages) {
        try {
          const msgs = await provider.getMessages(20);
          unread = msgs.filter((m) => m.read === false).length;
        } catch {
          unread = null;
        }
      }
      summaries.push({
        platform: status.platform,
        handle: status.account?.handle ?? null,
        highlight,
        followers: status.account?.followers ?? null,
        unreadMessages: unread,
        isConnected: status.capabilities.isConnected,
      });
    }
    auditAction(this.audit, {
      actor: "user:labeeb",
      actionClass: "social.summary.read",
      target: "social:*",
      outcome: "success",
      detail: { platforms: PLATFORMS.length },
    });
    return { summaries, statuses, timestamp: now() };
  }

  async accounts(): Promise<SocialAccountsResponse> {
    this.allow("social.account.read");
    const out: SocialAccountsResponse = { accounts: [], timestamp: now() };
    for (const platform of PLATFORMS) {
      const provider = this.providers.get(platform);
      if (!provider) continue;
      try {
        const acc = await provider.getAccount();
        if (acc) out.accounts.push(acc);
      } catch {
        // Soft-fail per-platform; the UI shows status-based attention.
      }
    }
    return out;
  }

  async feed(limit: number): Promise<SocialFeedResponse> {
    this.allow("social.feed.read");
    const clamped = Math.max(1, Math.min(limit, 25));
    const all = [];
    for (const platform of PLATFORMS) {
      const provider = this.providers.get(platform);
      if (!provider) continue;
      try {
        const posts = await provider.getFeed(clamped);
        all.push(...posts);
      } catch {
        // Soft-fail per-platform.
      }
    }
    all.sort((a, b) => b.postedAt.localeCompare(a.postedAt));
    return { posts: all.slice(0, clamped), timestamp: now() };
  }

  async messages(limit: number): Promise<SocialMessagesResponse> {
    this.allow("social.messages.read");
    const clamped = Math.max(1, Math.min(limit, 25));
    const out = [];
    for (const platform of PLATFORMS) {
      const provider = this.providers.get(platform);
      if (!provider) continue;
      try {
        const msgs = await provider.getMessages(clamped);
        out.push(...msgs);
      } catch {
        // Soft-fail per-platform.
      }
    }
    out.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    return { messages: out.slice(0, clamped), timestamp: now() };
  }

  // ---- Drafts ---------------------------------------------------------

  async createDraft(
    input: CreateSocialDraftRequest,
  ): Promise<CreateSocialDraftResponse> {
    this.allow("social.draft.create");
    const platform = input.platform;
    if (!PLATFORMS.includes(platform)) {
      throw new AppError("validation_error", 400, "Unknown platform.", {
        field: "platform",
      });
    }
    const body = (input.body ?? "").trim();
    if (!body) {
      throw new AppError("validation_error", 400, "Draft body cannot be empty.", {
        field: "body",
      });
    }
    if (body.length > DRAFT_BODY_HARD_CAP) {
      throw new AppError(
        "validation_error",
        400,
        `Body exceeds ${DRAFT_BODY_HARD_CAP}-character hard cap.`,
        { field: "body", length: body.length },
      );
    }
    const assetUrls = (input.assetUrls ?? []).filter(
      (u) => typeof u === "string" && u.startsWith("https://"),
    );
    const draft: SocialDraft = {
      id: `dft-${randomUUID()}`,
      platform,
      body,
      assetUrls,
      createdAt: now(),
      updatedAt: now(),
      published: false,
      publishedPostId: null,
    };
    this.drafts.set(draft.id, draft);
    const entry = auditAction(this.audit, {
      actor: "user:labeeb",
      actionClass: "social.draft.create",
      target: `social:${platform}`,
      outcome: "success",
      detail: {
        draftId: draft.id,
        bodyLength: draft.body.length,
        assetCount: draft.assetUrls.length,
      },
    });
    return { draft, auditId: entry.id, timestamp: now() };
  }

  listDrafts(): SocialDraftsResponse {
    this.allow("social.draft.read");
    const drafts = [...this.drafts.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    return { drafts, timestamp: now() };
  }

  // ---- Publish --------------------------------------------------------

  async publish(draftId: string): Promise<PublishResult> {
    this.allow("social.publish");
    const draft = this.drafts.get(draftId);
    if (!draft) {
      throw new AppError("not_found", 404, "Draft not found.", { draftId });
    }
    if (draft.published) {
      throw new AppError(
        "validation_error",
        409,
        "Draft already published.",
        { draftId, providerPostId: draft.publishedPostId },
      );
    }
    const provider = this.providers.get(draft.platform);
    if (!provider) {
      throw new ForbiddenError("No provider configured for platform.", {
        platform: draft.platform,
      });
    }
    const result = await provider.publish(draft);
    let updated: SocialDraft = draft;
    if (result.state === "published" || result.state === "queued") {
      updated = {
        ...draft,
        published: true,
        publishedPostId: result.providerPostId,
        updatedAt: now(),
      };
      this.drafts.set(draft.id, updated);
    }
    const entry = auditAction(this.audit, {
      actor: "user:labeeb",
      actionClass: "social.publish",
      target: `social:${draft.platform}`,
      outcome:
        result.state === "published" || result.state === "queued"
          ? "success"
          : "failure",
      detail: {
        draftId: draft.id,
        state: result.state,
        reason: result.reason,
        providerPostId: result.providerPostId,
      },
    });
    return {
      draft: updated,
      providerPostId: result.providerPostId,
      state: result.state,
      reason: result.reason,
      auditId: entry.id,
      timestamp: now(),
    };
  }

  // ---- Internal -------------------------------------------------------

  private allow(actionClass: string): void {
    assertAllow(actionClass, {
      onNonAllow: "forbidden-on-non-allow",
      messageStyle: "reason-with-details",
      fallbackMessage: "Action denied.",
    });
  }

  private async describeProviderStatus(
    platform: SocialPlatform,
  ): Promise<SocialProviderStatus> {
    const provider = this.providers.get(platform);
    if (!provider) {
      return {
        platform,
        displayName: platform,
        capabilities: emptyCapabilities(),
        note: "No provider registered.",
        account: null,
        lastSyncAt: null,
      };
    }
    const state = await provider.describeState();
    const caps = provider.capabilities();
    const account = state.ok ? await provider.getAccount().catch(() => null) : null;
    if (account) this.lastSyncAt = now();
    return {
      platform,
      displayName: provider.displayName,
      capabilities: caps,
      note: state.note,
      account,
      lastSyncAt: this.lastSyncAt,
    };
  }
}

function emptyCapabilities() {
  return {
    canReadPosts: false,
    canReadMessages: false,
    canCreateDraft: false,
    canPublishText: false,
    canPublishImage: false,
    canPublishVideo: false,
    requiresManualAuth: true,
    isConnected: false,
  };
}

function now(): string {
  return new Date().toISOString();
}
