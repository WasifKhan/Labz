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

import { request } from "./_client";

export const phone = {
  summary: () => request<PhoneSummaryResponse>("/api/phone/summary"),
  status: () => request<PhoneProviderStatus>("/api/phone/status"),
  messages: (limit?: number) =>
    request<PhoneMessagesResponse>(
      `/api/phone/messages${limit ? `?limit=${limit}` : ""}`,
    ),
  location: () => request<PhoneLocationResponse>("/api/phone/location"),
  apps: () => request<PhoneAppsResponse>("/api/phone/apps"),
  deviceStatus: () =>
    request<PhoneDeviceStatusResponse>("/api/phone/device-status"),
  send: (body: SendMessageRequest) =>
    request<SendMessageResult>("/api/phone/messages/send", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
