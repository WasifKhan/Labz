import type {
  CalendarEventDetailResponse,
  CalendarSnippetsResponse,
  DriveFileDetailResponse,
  DriveFilePreviewResponse,
  DriveSnippetsResponse,
  GmailAttachmentHandle,
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
  GmailDraftSuggestRequest,
  GmailDraftSuggestResponse,
  GmailMarkReadResponse,
  GmailMessageDetailResponse,
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestionsResponse,
  GmailSendRequest,
  GmailSendResponse,
  GmailSnippetsResponse,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleMutationExecuteRequest,
  GoogleStatusResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const google = {
  status: () => request<GoogleStatusResponse>("/api/google/status"),
  authUrl: () => request<GoogleAuthUrlResponse>("/api/google/auth/url"),
  disconnect: () =>
    request<GoogleDisconnectResponse>("/api/google/disconnect", { method: "POST" }),
  gmail: (limit?: number, opts: { unreadOnly?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (limit) params.set("limit", String(limit));
    if (opts.unreadOnly) params.set("unread", "1");
    const qs = params.toString();
    return request<GmailSnippetsResponse>(
      `/api/google/gmail/recent${qs ? `?${qs}` : ""}`,
    );
  },
  calendar: (limit?: number) =>
    request<CalendarSnippetsResponse>(
      `/api/google/calendar/upcoming${limit ? `?limit=${limit}` : ""}`,
    ),
  drive: (limit?: number) =>
    request<DriveSnippetsResponse>(
      `/api/google/drive/recent${limit ? `?limit=${limit}` : ""}`,
    ),
  gmailMessage: (id: string) =>
    request<GmailMessageDetailResponse>(
      `/api/google/gmail/message/${encodeURIComponent(id)}`,
    ),
  gmailMarkRead: (id: string) =>
    request<GmailMarkReadResponse>(
      `/api/google/gmail/message/${encodeURIComponent(id)}/mark-read`,
      { method: "POST" },
    ),
  calendarEvent: (id: string) =>
    request<CalendarEventDetailResponse>(
      `/api/google/calendar/event/${encodeURIComponent(id)}`,
    ),
  driveFile: (id: string) =>
    request<DriveFileDetailResponse>(
      `/api/google/drive/file/${encodeURIComponent(id)}`,
    ),
  driveFilePreview: (id: string) =>
    request<DriveFilePreviewResponse>(
      `/api/google/drive/file/${encodeURIComponent(id)}/preview`,
    ),
  suggestDraft: (body: GmailDraftSuggestRequest) =>
    request<GmailDraftSuggestResponse>("/api/google/gmail/draft-suggest", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  gmailRecipientSuggestions: () =>
    request<GmailRecipientSuggestionsResponse>(
      "/api/google/gmail/recipient-suggestions",
    ),
  prepareSend: (body: GmailPrepareSendRequest) =>
    request<GmailPrepareSendResponse>("/api/google/gmail/prepare-send", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  send: (body: GmailSendRequest) =>
    request<GmailSendResponse>("/api/google/gmail/send", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  // ADR-0030 §3.1 — multipart upload of a single attachment file.
  // Returns an opaque handle the prepare body references; the bytes
  // never enter any JSON request shape.
  uploadAttachment: (file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    return request<GmailAttachmentHandle>(
      "/api/google/gmail/attachment/upload",
      { method: "POST", body: form, multipart: true },
    );
  },
  prepareDraftCreate: (body: GmailDraftCreateRequest) =>
    request<GmailDraftPrepareResponse>(
      "/api/google/gmail/draft/create/prepare",
      { method: "POST", body: JSON.stringify(body) },
    ),
  executeDraftCreate: (body: GoogleMutationExecuteRequest) =>
    request<GmailDraftExecuteResponse>("/api/google/gmail/draft/create", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
