// Typed fetch helpers. The browser only ever talks to apps/backend/.
// Shapes come from @waz/contracts — never hand-rolled here.

import type {
  ApplicationPackageResponse,
  ApplicationPreparationRequest,
  ApplicationRecordsResponse,
  ApplicationSubmissionRequest,
  ApplicationSubmissionResponse,
  ApplyCanonicalRequest,
  ApplyCanonicalResponse,
  ApprovalDecisionRequest,
  ApprovalDecisionResponse,
  ApprovalsListResponse,
  AvailableJobsResponse,
  BankingAccountsResponse,
  BankingHealthResponse,
  BankingSummaryResponse,
  BankingTransactionsResponse,
  CalendarEventDetailResponse,
  CalendarSnippetsResponse,
  CandidatePackageResponse,
  ChatRequest,
  ChatResponse,
  DriveFileDetailResponse,
  DriveFilePreviewResponse,
  DriveSnippetsResponse,
  ErrorEnvelope,
  GmailDraftSuggestRequest,
  GmailDraftSuggestResponse,
  GmailMessageDetailResponse,
  GmailPrepareSendRequest,
  GmailPrepareSendResponse,
  GmailRecipientSuggestionsResponse,
  GmailSendRequest,
  GmailSendResponse,
  GmailSnippetsResponse,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleStatusResponse,
  HealthResponse,
  IntegrationsResponse,
  JobDetailResponse,
  JobListingsResponse,
  JobProviderStatusResponse,
  StatusResponse,
} from "@waz/contracts";

export type Loadable<T> =
  | { state: "loading" }
  | { state: "ok"; value: T }
  | { state: "error"; message: string; code?: string };

class ApiError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function request<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let code: string | undefined;
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as ErrorEnvelope;
      if (body?.error) {
        code = body.error.code;
        message = body.error.message;
      }
    } catch {
      // body wasn't JSON; keep the HTTP status message
    }
    throw new ApiError(message, code);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => request<HealthResponse>("/health"),
  status: () => request<StatusResponse>("/api/status"),
  integrations: () => request<IntegrationsResponse>("/api/integrations"),
  chat: (body: ChatRequest) =>
    request<ChatResponse>("/api/chat", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  google: {
    status: () => request<GoogleStatusResponse>("/api/google/status"),
    authUrl: () => request<GoogleAuthUrlResponse>("/api/google/auth/url"),
    disconnect: () =>
      request<GoogleDisconnectResponse>("/api/google/disconnect", { method: "POST" }),
    gmail: (limit?: number) =>
      request<GmailSnippetsResponse>(
        `/api/google/gmail/recent${limit ? `?limit=${limit}` : ""}`,
      ),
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
  },
  approvals: {
    list: () => request<ApprovalsListResponse>("/api/approvals"),
    pending: () => request<ApprovalsListResponse>("/api/approvals/pending"),
    decide: (id: string, body: ApprovalDecisionRequest) =>
      request<ApprovalDecisionResponse>(
        `/api/approvals/${encodeURIComponent(id)}/decision`,
        { method: "POST", body: JSON.stringify(body) },
      ),
  },
  banking: {
    health: () => request<BankingHealthResponse>("/api/banking/health"),
    accounts: () => request<BankingAccountsResponse>("/api/banking/accounts"),
    summary: () => request<BankingSummaryResponse>("/api/banking/summary"),
    recentTransactions: () =>
      request<BankingTransactionsResponse>("/api/banking/transactions/recent"),
  },
  jobs: {
    status: () => request<JobProviderStatusResponse>("/api/jobs/status"),
    listings: (perProvider?: number) =>
      request<JobListingsResponse>(
        `/api/jobs/listings${perProvider ? `?perProvider=${perProvider}` : ""}`,
      ),
    detail: (jobId: string) =>
      request<JobDetailResponse>(`/api/jobs/${encodeURIComponent(jobId)}`),
    candidatePackage: (jobId: string) =>
      request<CandidatePackageResponse>(
        `/api/jobs/${encodeURIComponent(jobId)}/candidate-package`,
      ),
    prepareApplication: (body: ApplicationPreparationRequest) =>
      request<ApplicationPackageResponse>("/api/jobs/applications/prepare", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    submitApplication: (id: string, body: ApplicationSubmissionRequest) =>
      request<ApplicationSubmissionResponse>(
        `/api/jobs/applications/${encodeURIComponent(id)}/submit`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    available: (perProvider?: number) =>
      request<AvailableJobsResponse>(
        `/api/jobs/available${perProvider ? `?perProvider=${perProvider}` : ""}`,
      ),
    applyCanonical: (canonicalId: string, body: ApplyCanonicalRequest = {}) =>
      request<ApplyCanonicalResponse>(
        `/api/jobs/canonical/${encodeURIComponent(canonicalId)}/apply`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    applicationRecords: () =>
      request<ApplicationRecordsResponse>("/api/jobs/application-records"),
  },
};

export function errorMessage(e: unknown): { message: string; code?: string } {
  if (e instanceof ApiError) return { message: e.message, code: e.code };
  if (e instanceof Error) return { message: e.message };
  return { message: String(e) };
}
