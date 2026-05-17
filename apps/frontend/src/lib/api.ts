// Typed fetch helpers. The browser only ever talks to apps/backend/.
// Shapes come from @waz/contracts — never hand-rolled here.

import type {
  AuthLoginUrlResponse,
  AuthLogoutResponse,
  AuthSessionResponse,
  ConversationDetailResponse,
  ConversationListResponse,
  DriveTruthSyncResponse,
  MemoryDeleteResponse,
  MemoryListResponse,
  MemoryUpsertRequest,
  MemoryUpsertResponse,
  StartupContextResponse,
  CreateSocialDraftRequest,
  CreateSocialDraftResponse,
  HealthActivityResponse,
  HealthHeartRateResponse,
  HealthProviderStatus,
  HealthSleepResponse,
  HealthSummaryResponse,
  HealthWorkoutsResponse,
  PhoneAppsResponse,
  PhoneDeviceStatusResponse,
  PhoneLocationResponse,
  PhoneMessagesResponse,
  PhoneProviderStatus,
  PhoneSummaryResponse,
  PublishResult,
  SendMessageRequest,
  SendMessageResult,
  SocialAccountsResponse,
  SocialDraftsResponse,
  SocialFeedResponse,
  SocialMessagesResponse,
  SocialProviderStatusResponse,
  SocialSummaryResponse,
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
  CreateStandingDismissRuleRequest,
  CreateStandingDismissRuleResponse,
  DeleteStandingDismissRuleResponse,
  DeleteUserPreferenceResponse,
  DismissedJobsResponse,
  DriveFileDetailResponse,
  DriveFilePreviewResponse,
  DriveSnippetsResponse,
  ErrorEnvelope,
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
  GoogleMutationExecuteRequest,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleStatusResponse,
  HealthResponse,
  WeatherCurrentResponse,
  IntegrationsResponse,
  JobDetailResponse,
  JobDismissRequest,
  JobDismissResponse,
  JobListingsResponse,
  JobProviderStatusResponse,
  JobRestoreResponse,
  PeopleListResponse,
  SetUserPreferenceRequest,
  SetUserPreferenceResponse,
  StandingDismissRulesResponse,
  StatusResponse,
  UserPreferencesResponse,
  VoiceCheckRequest,
  VoiceCheckResponse,
} from "@waz/contracts";

export type Loadable<T> =
  | { state: "loading" }
  | { state: "ok"; value: T }
  | { state: "error"; message: string; code?: string };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Resolve the URL the browser should hit (ADR-0022).
 *
 * In the local Compose / Vite dev setup, the dev server proxies
 * `/api/*` to the backend so we keep using relative paths. In the
 * production split deployment, the frontend is served from a
 * different origin (Vercel) and `VITE_BACKEND_URL` is the backend
 * host — request paths are prefixed with it. Trailing slashes on
 * the env value are normalised so config errors don't produce
 * `https://api.waz.ai//api/foo`.
 */
const BACKEND_BASE = ((): string => {
  const raw = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
    ?.VITE_BACKEND_URL;
  if (!raw) return "";
  if (typeof raw !== "string") return "";
  if (raw === "http://backend:4000") return "";
  return raw.replace(/\/$/, "");
})();

function buildUrl(path: string): string {
  if (!BACKEND_BASE) return path;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return BACKEND_BASE + (path.startsWith("/") ? path : `/${path}`);
}

/**
 * 401 listeners — registered by `useAuth` so the SPA can redirect
 * to /login when the session cookie is missing or expired. We avoid
 * a hard `window.location.href` from here so tests don't need a
 * navigator stub.
 */
type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();
export function onUnauthorized(fn: UnauthorizedListener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

async function request<T>(
  path: string,
  init?: RequestInit & { multipart?: boolean },
): Promise<T> {
  const { multipart, ...rest } = init ?? {};
  // For multipart bodies the browser must pick the Content-Type so the
  // multipart boundary is generated correctly; for everything else we
  // default to application/json when a body is present.
  const wantsJsonContentType = !multipart && Boolean(rest.body);
  const res = await fetch(buildUrl(path), {
    ...rest,
    // ADR-0022: cross-origin requests must carry the session cookie.
    // Same-origin requests treat `include` the same as `same-origin`.
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(wantsJsonContentType ? { "Content-Type": "application/json" } : {}),
      ...(rest.headers ?? {}),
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
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      for (const fn of unauthorizedListeners) {
        try {
          fn();
        } catch {
          /* listener errors must not break the original failure */
        }
      }
    }
    throw new ApiError(message, code, res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => request<HealthResponse>("/health"),
  status: () => request<StatusResponse>("/api/status"),
  weather: (location = "toronto") =>
    request<WeatherCurrentResponse>(
      `/api/weather/current?location=${encodeURIComponent(location)}`,
    ),
  integrations: () => request<IntegrationsResponse>("/api/integrations"),
  auth: {
    session: () => request<AuthSessionResponse>("/api/auth/session"),
    loginUrl: () => request<AuthLoginUrlResponse>("/api/auth/login"),
    logout: () =>
      request<AuthLogoutResponse>("/api/auth/logout", { method: "POST" }),
  },
  chat: (body: ChatRequest) =>
    request<ChatResponse>("/api/chat", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  voice: {
    verify: (body: VoiceCheckRequest) =>
      request<VoiceCheckResponse>("/api/voice/verify", {
        method: "POST",
        body: JSON.stringify(body),
      }),
  },
  google: {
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
    dismiss: (canonicalId: string, body: JobDismissRequest = {}) =>
      request<JobDismissResponse>(
        `/api/jobs/canonical/${encodeURIComponent(canonicalId)}/dismiss`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    restore: (canonicalId: string) =>
      request<JobRestoreResponse>(
        `/api/jobs/canonical/${encodeURIComponent(canonicalId)}/restore`,
        { method: "POST", body: JSON.stringify({}) },
      ),
    dismissed: () => request<DismissedJobsResponse>("/api/jobs/dismissed"),
    standingRules: () =>
      request<StandingDismissRulesResponse>("/api/jobs/standing-rules"),
    createStandingRule: (body: CreateStandingDismissRuleRequest) =>
      request<CreateStandingDismissRuleResponse>("/api/jobs/standing-rules", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    deleteStandingRule: (ruleId: string) =>
      request<DeleteStandingDismissRuleResponse>(
        `/api/jobs/standing-rules/${encodeURIComponent(ruleId)}`,
        { method: "DELETE" },
      ),
  },
  people: {
    list: () => request<PeopleListResponse>("/api/people"),
  },
  preferences: {
    list: () => request<UserPreferencesResponse>("/api/preferences"),
    set: (key: string, body: SetUserPreferenceRequest) =>
      request<SetUserPreferenceResponse>(
        `/api/preferences/${encodeURIComponent(key)}`,
        { method: "PUT", body: JSON.stringify(body) },
      ),
    delete: (key: string) =>
      request<DeleteUserPreferenceResponse>(
        `/api/preferences/${encodeURIComponent(key)}`,
        { method: "DELETE" },
      ),
  },
  phone: {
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
  },
  // `healthMetrics` (not `health`) to avoid colliding with
  // `api.health()` — the liveness probe at GET /health that the
  // root App polls.
  healthMetrics: {
    status: () => request<HealthProviderStatus>("/api/health/provider-status"),
    summary: () => request<HealthSummaryResponse>("/api/health/summary"),
    sleep: () => request<HealthSleepResponse>("/api/health/sleep"),
    heartRate: () => request<HealthHeartRateResponse>("/api/health/heart-rate"),
    activity: () => request<HealthActivityResponse>("/api/health/activity"),
    workouts: (limit?: number) =>
      request<HealthWorkoutsResponse>(
        `/api/health/workouts${limit ? `?limit=${limit}` : ""}`,
      ),
  },
  context: {
    startup: () => request<StartupContextResponse>("/api/context/startup"),
  },
  memory: {
    list: () => request<MemoryListResponse>("/api/memory"),
    upsert: (body: MemoryUpsertRequest) =>
      request<MemoryUpsertResponse>("/api/memory", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    delete: (id: string) =>
      request<MemoryDeleteResponse>(`/api/memory/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    syncDrive: () =>
      request<DriveTruthSyncResponse>("/api/memory/sync-drive", {
        method: "POST",
      }),
  },
  conversations: {
    list: () => request<ConversationListResponse>("/api/conversations"),
    detail: (id: string) =>
      request<ConversationDetailResponse>(
        `/api/conversations/${encodeURIComponent(id)}`,
      ),
  },
  social: {
    summary: () => request<SocialSummaryResponse>("/api/social/summary"),
    statuses: () =>
      request<SocialProviderStatusResponse>("/api/social/provider-status"),
    accounts: () => request<SocialAccountsResponse>("/api/social/accounts"),
    feed: (limit?: number) =>
      request<SocialFeedResponse>(
        `/api/social/feed${limit ? `?limit=${limit}` : ""}`,
      ),
    messages: (limit?: number) =>
      request<SocialMessagesResponse>(
        `/api/social/messages${limit ? `?limit=${limit}` : ""}`,
      ),
    drafts: () => request<SocialDraftsResponse>("/api/social/drafts"),
    createDraft: (body: CreateSocialDraftRequest) =>
      request<CreateSocialDraftResponse>("/api/social/drafts", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    publish: (draftId: string) =>
      request<PublishResult>("/api/social/publish", {
        method: "POST",
        body: JSON.stringify({ draftId }),
      }),
  },
};

export function errorMessage(e: unknown): { message: string; code?: string } {
  if (e instanceof ApiError) return { message: e.message, code: e.code };
  if (e instanceof Error) return { message: e.message };
  return { message: String(e) };
}
