import type { FastifyInstance } from "fastify";
import type {
  CreateSocialDraftRequest,
  CreateSocialDraftResponse,
  PublishRequest,
  PublishResult,
  SocialAccountsResponse,
  SocialDraftsResponse,
  SocialFeedResponse,
  SocialMessagesResponse,
  SocialProviderStatusResponse,
  SocialSummaryResponse,
} from "@labz/contracts";

/**
 * Social media routes. Reads are GET; draft creation and publishing
 * are POST. The publish endpoint requires an explicit draft id —
 * there is no "publish freeform" call.
 */
export async function registerSocialRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get<{ Reply: SocialSummaryResponse }>(
    "/api/social/summary",
    async () => app.services.social.summary(),
  );

  app.get<{ Reply: SocialProviderStatusResponse }>(
    "/api/social/provider-status",
    async () => app.services.social.statuses(),
  );

  app.get<{ Reply: SocialAccountsResponse }>(
    "/api/social/accounts",
    async () => app.services.social.accounts(),
  );

  app.get<{ Reply: SocialFeedResponse; Querystring: { limit?: string } }>(
    "/api/social/feed",
    async (req) => {
      const limit = Number(req.query.limit ?? "12");
      const safe = Number.isFinite(limit) ? Math.trunc(limit) : 12;
      return app.services.social.feed(safe);
    },
  );

  app.get<{ Reply: SocialMessagesResponse; Querystring: { limit?: string } }>(
    "/api/social/messages",
    async (req) => {
      const limit = Number(req.query.limit ?? "12");
      const safe = Number.isFinite(limit) ? Math.trunc(limit) : 12;
      return app.services.social.messages(safe);
    },
  );

  app.get<{ Reply: SocialDraftsResponse }>(
    "/api/social/drafts",
    async () => app.services.social.listDrafts(),
  );

  app.post<{
    Body: CreateSocialDraftRequest;
    Reply: CreateSocialDraftResponse;
  }>(
    "/api/social/drafts",
    {
      schema: {
        body: {
          type: "object",
          required: ["platform", "body"],
          additionalProperties: false,
          properties: {
            platform: { type: "string", enum: ["instagram", "x", "youtube"] },
            body: { type: "string", minLength: 1, maxLength: 5000 },
            assetUrls: {
              type: "array",
              items: { type: "string", maxLength: 2048 },
              maxItems: 4,
            },
          },
        },
      },
    },
    async (req) => app.services.social.createDraft(req.body),
  );

  app.post<{ Body: PublishRequest; Reply: PublishResult }>(
    "/api/social/publish",
    {
      schema: {
        body: {
          type: "object",
          required: ["draftId"],
          additionalProperties: false,
          properties: {
            draftId: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
      },
    },
    async (req) => app.services.social.publish(req.body.draftId),
  );
}
