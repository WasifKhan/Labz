import type { FastifyInstance } from "fastify";
import type {
  PhoneAppsResponse,
  PhoneDeviceStatusResponse,
  PhoneLocationResponse,
  PhoneMessagesResponse,
  PhoneProviderStatus,
  PhoneSummaryResponse,
  SendMessageRequest,
  SendMessageResult,
} from "@labz/contracts";

/**
 * Phone integration routes. All reads are GET; the single mutator is
 * `POST /api/phone/messages/send`, which the service layer audits +
 * validates before any provider call.
 *
 * Real SMS-out remains gated by config; the Twilio + Mobile Bridge
 * provider stubs return `state: "blocked"` until Labeeb explicitly
 * authorises live sending (root CLAUDE.md §12).
 */
export async function registerPhoneRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: PhoneSummaryResponse }>(
    "/api/phone/summary",
    async () => app.services.phone.summary(),
  );

  app.get<{ Reply: PhoneProviderStatus }>(
    "/api/phone/status",
    async () => app.services.phone.status(),
  );

  app.get<{
    Reply: PhoneMessagesResponse;
    Querystring: { limit?: string };
  }>("/api/phone/messages", async (req) => {
    const limit = Number(req.query.limit ?? "20");
    const safe = Number.isFinite(limit) ? Math.trunc(limit) : 20;
    return app.services.phone.messages(safe);
  });

  app.get<{ Reply: PhoneLocationResponse }>(
    "/api/phone/location",
    async () => app.services.phone.location(),
  );

  app.get<{ Reply: PhoneAppsResponse }>(
    "/api/phone/apps",
    async () => app.services.phone.apps(),
  );

  app.get<{ Reply: PhoneDeviceStatusResponse }>(
    "/api/phone/device-status",
    async () => app.services.phone.deviceStatus(),
  );

  app.post<{ Body: SendMessageRequest; Reply: SendMessageResult }>(
    "/api/phone/messages/send",
    {
      schema: {
        body: {
          type: "object",
          required: ["toPhoneNumber", "body"],
          additionalProperties: false,
          properties: {
            toPhoneNumber: { type: "string", minLength: 1, maxLength: 32 },
            toDisplayName: { type: "string", maxLength: 120 },
            body: { type: "string", minLength: 1, maxLength: 1600 },
          },
        },
      },
    },
    async (req) => app.services.phone.sendMessage(req.body),
  );
}
