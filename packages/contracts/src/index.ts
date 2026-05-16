// Typed contracts between Waz subsystems.
//
// Every public backend endpoint and every cross-subsystem boundary
// is described here. Clients consume these types — they never hand-
// roll request or response shapes. See apps/backend/CLAUDE.md and
// apps/frontend/CLAUDE.md.

// ---------- Common -----------------------------------------------------

export type LayerHealth =
  | "stub"
  | "configured"
  | "not-configured"
  | "ready"
  | "degraded";

export interface LayerStatus {
  name: string;
  status: LayerHealth;
  notes?: string;
}

/** Canonical error response shape for every 4xx / 5xx response. */
export interface ErrorEnvelope {
  error: {
    /** Stable machine-readable code, e.g. "validation_error". */
    code: ErrorCode;
    /** Human-readable, safe-for-display message. Never includes secrets. */
    message: string;
    /** Optional structured detail. Never includes secrets or full payloads. */
    details?: Record<string, unknown>;
    /** Request id for correlation with logs / audit. */
    requestId: string;
  };
}

export type ErrorCode =
  | "validation_error"
  | "not_found"
  | "unauthorized"
  | "forbidden"
  | "approval_required"
  | "rate_limited"
  | "service_unavailable"
  | "upstream_error"
  | "internal_error";

// ---------- Health / status -------------------------------------------

export interface HealthResponse {
  status: "ok";
  service: "waz-backend";
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface StatusResponse {
  service: "waz-backend";
  environment: "development" | "production" | "test";
  layers: {
    auth: LayerStatus;
    integrations: LayerStatus;
    orchestration: LayerStatus;
    persistence: LayerStatus;
    llm: LayerStatus;
    audit: LayerStatus;
    approvals: LayerStatus;
    /** Identity + per-source readiness for Wasif-first personal context (ADR-0007). */
    personal: PersonalContextStatus;
  };
  authorizedIntegrations: string[];
  /**
   * True iff every integration the home page treats as REQUIRED is
   * healthy. When false, the frontend renders a load-time error
   * state naming `missingRequired` instead of degrading panels
   * silently (ADR-0007 §4 / root CLAUDE.md §5.5).
   */
  requiredIntegrationsReady: boolean;
  /** Stable keys identifying broken required integrations. */
  missingRequired: string[];
  timestamp: string;
}

/**
 * Status of Wasif-first personal context. Reports identity load state
 * and per-source readiness so the frontend can show a single, clear
 * error when something required is broken.
 */
export interface PersonalContextStatus extends LayerStatus {
  /** True iff display name + primary email are loaded from config. */
  identityLoaded: boolean;
  /** Configured display name, when loaded. Non-secret. */
  displayName: string | null;
  /** Configured primary email, when loaded. Non-secret. */
  primaryEmail: string | null;
  /** Per-source readiness used by the home page panels. */
  sources: PersonalContextSource[];
}

export type PersonalContextSourceState =
  /** OAuth client / env not configured. */
  | "not-configured"
  /** Configured but not connected. */
  | "not-connected"
  /** Connected but missing the scope this surface needs. */
  | "scope-missing"
  /** Ready to serve reads. */
  | "ready"
  /** Configured surface required by the UI but reachable in error. */
  | "error";

export interface PersonalContextSource {
  /** Stable id used by the frontend, e.g. "google.gmail". */
  id: string;
  /** Human-readable label, e.g. "Gmail". */
  label: string;
  state: PersonalContextSourceState;
  /** Whether the home page treats this source as required at load. */
  required: boolean;
  /** Short, safe-for-display reason for the current state. */
  reason: string;
}

// ---------- Integrations ----------------------------------------------

export type IntegrationStatus =
  | "not-configured"
  | "configured-not-authorized"
  | "authorized";

export interface IntegrationDescriptor {
  id: string;
  displayName: string;
  status: IntegrationStatus;
  /** ADR id that would authorize this integration (or null if none yet). */
  authorizingAdr: string | null;
  /** Free-text notes for the operator. Never includes secrets. */
  notes: string;
}

export interface IntegrationsResponse {
  integrations: IntegrationDescriptor[];
  timestamp: string;
}

// ---------- Weather (ADR-0025) ----------------------------------------

export type WeatherProviderId = "open-meteo";

export type WeatherIcon =
  | "sun"
  | "cloud-sun"
  | "cloud"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "storm";

export interface WeatherLocation {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  timezone: string;
}

export interface WeatherCurrentConditions {
  temperatureC: number;
  condition: string;
  icon: WeatherIcon;
  weatherCode: number;
  isDay: boolean | null;
  observedAt: string;
}

export interface WeatherForecastPoint {
  time: string;
  temperatureC: number;
  condition: string;
  icon: WeatherIcon;
  weatherCode: number;
}

export interface WeatherCurrentResponse {
  provider: WeatherProviderId;
  location: WeatherLocation;
  units: {
    temperature: "celsius";
  };
  current: WeatherCurrentConditions;
  forecast: WeatherForecastPoint[];
  fetchedAt: string;
  expiresAt: string;
  stale: boolean;
  cacheAgeSeconds: number;
}

// ---------- Chat (foundation-test, ADR-0003) --------------------------

export interface ChatRequest {
  prompt: string;
  /** Optional override; defaults to the backend's configured model. */
  model?: string;
  /**
   * Optional client-stable session id (ADR-0021). When present the
   * backend threads this message into the existing conversation
   * record. When absent a fresh session is created and its id is
   * echoed back in the response so the frontend can latch it in
   * localStorage.
   */
  sessionId?: string;
  /** Optional source-surface label (defaults to "chat"). */
  surface?: string;
}

export interface ChatResponse {
  /** Audit-log entry id for the call. */
  auditId: string;
  model: string;
  content: string;
  /** Token usage if the provider returned it. */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latencyMs: number;
  timestamp: string;
  /**
   * Persistent-conversation echo (ADR-0021). The session id is
   * either the one the client sent or a freshly-minted one; per-
   * message ids let the client cross-reference back to the
   * durable log later.
   */
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
  /**
   * Number of durable-memory records the chat service retrieved
   * and injected into the system prompt. Surfaced for the
   * inspection UI; never includes the record contents.
   */
  memoryUsed: number;
}

// ---------- Voice / TTS (ADR-0020) ------------------------------------

/**
 * POST /api/voice/speak — synthesize a short utterance via the
 * configured neural-TTS provider (OpenAI under ADR-0020).
 *
 * Response is binary audio (`Content-Type: audio/mpeg` by default,
 * or whatever `format` was requested). The audit-log id and other
 * metadata are returned in response headers:
 *   - `X-Audit-Id`     — audit-log entry id for the call.
 *   - `X-Voice-Model`  — provider model id used.
 *   - `X-Voice-Voice`  — provider voice id used.
 *   - `X-Voice-Format` — audio container ("mp3" | "wav" | "opus" | ...).
 *   - `X-Latency-Ms`   — server-measured end-to-end latency.
 *
 * On missing key or upstream failure the server replies with a
 * standard `ErrorEnvelope` JSON body and the appropriate status
 * (503 / 502 / 4xx). The frontend Voice Agent treats any non-2xx
 * as "no-adapter" and falls back silently to Web Speech.
 */
export interface VoiceSpeakRequest {
  /**
   * The text to speak. Prepared / truncated by the frontend Voice
   * Agent before sending; the backend still enforces a hard cap.
   */
  text: string;
  /**
   * Optional free-text style direction for adapters that accept one
   * (OpenAI `gpt-4o-mini-tts` passes this through as `instructions`).
   * The frontend Voice Agent forwards `VoiceProfile.stylePrompt`.
   */
  instructions?: string;
  /** Override the backend's configured TTS voice id. */
  voice?: string;
  /** Override the backend's configured TTS model id. */
  model?: string;
  /** Override the response audio format. Defaults to "mp3". */
  format?: "mp3" | "wav" | "opus" | "aac" | "flac" | "pcm";
  /**
   * Stable id of the requesting voice profile. Recorded in audit
   * detail so future profile-tuning experiments are queryable.
   */
  profileId?: string;
}

// ---------- Approvals (scaffolding) -----------------------------------

export type RiskClass = "low" | "medium" | "high";
export type Reversibility = "reversible" | "partially-reversible" | "irreversible";
export type ApprovalState = "pending" | "granted" | "denied" | "expired";

export interface ApprovalRequest {
  /** Stable id assigned by the backend. */
  id: string;
  /** Action class (e.g. "google.calendar.event.update"). */
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  /** One-sentence human-readable intent (per docs/risk-model/approval-gates.md §1). */
  intent: string;
  /** Target system/resource — never a secret. */
  target: string;
  /** Substantive payload preview shown to Wasif. */
  payloadPreview: string;
  /** Workflow / step ids for trace correlation. */
  workflowId: string | null;
  stepId: string | null;
  /** ISO timestamps. */
  createdAt: string;
  expiresAt: string;
  state: ApprovalState;
  /** Populated when state ≠ "pending". */
  decidedAt?: string;
  decisionReason?: string;
}

export interface ApprovalsListResponse {
  approvals: ApprovalRequest[];
  timestamp: string;
}

export interface ApprovalDecisionRequest {
  decision: "grant" | "deny";
  /** Optional reason captured in the audit log. */
  reason?: string;
}

export interface ApprovalDecisionResponse {
  approval: ApprovalRequest;
  auditId: string;
}

// ---------- Google integration (ADR-0004) -----------------------------

/** Connection state for the Google integration surface. */
export type GoogleConnectionState =
  | "not-configured" // OAuth client credentials are missing.
  | "disconnected"   // Credentials present, no tokens stored.
  | "connected"      // Tokens present; scopes recorded.
  | "error";         // Token refresh failed or upstream revoked.

export interface GoogleIdentity {
  email: string;
  displayName: string | null;
}

export interface GoogleStatusResponse {
  state: GoogleConnectionState;
  /** Why we are in this state. Safe-for-display. Never includes secrets. */
  reason: string;
  /** Scopes the currently stored token actually holds. Empty when disconnected. */
  scopes: string[];
  /** Scopes the OAuth flow will request when the user clicks "Connect". */
  requestedScopes: string[];
  /** Surfaces declared authorized for this slice. */
  surfaces: Array<{
    id:
      | "identity"
      | "gmail"
      | "gmail-send"
      | "calendar"
      | "drive"
      | "docs"
      | "contacts"
      | "maps";
    enabled: boolean;
    note: string;
  }>;
  /** Account identity once connected. Null when disconnected. */
  identity: GoogleIdentity | null;
  /** ISO timestamp the tokens were minted, if any. */
  connectedAt: string | null;
  timestamp: string;
}

export interface GoogleAuthUrlResponse {
  /** The Google consent URL the browser should be redirected to. */
  url: string;
  /** Single-use state value the callback must echo. */
  state: string;
  /** TTL of the state nonce, seconds. */
  expiresInSeconds: number;
  /** Scopes the URL includes. */
  scopes: string[];
}

export interface GoogleDisconnectResponse {
  state: "disconnected";
  /** Audit-log entry id for the disconnect. */
  auditId: string;
  /** Whether the upstream /revoke endpoint accepted the request. */
  revokedUpstream: boolean;
  timestamp: string;
}

/** Common envelope for every snippet endpoint. */
export type GoogleSnippetEnvelope<T> =
  | {
      state: "connected";
      items: T[];
      /** ISO timestamp the data was fetched. */
      fetchedAt: string;
      /** Scope used for the request. */
      scope: string;
      /** Audit-log entry id for the fetch. */
      auditId: string;
    }
  | {
      state: "disconnected";
      /** Why we are disconnected (e.g., "no tokens stored"). */
      reason: string;
      timestamp: string;
    };

export interface GmailSnippet {
  id: string;
  threadId: string;
  /** Sender display name; falls back to the address when missing. */
  fromName: string;
  fromAddress: string;
  subject: string;
  /** Plain-text snippet from Gmail (already truncated upstream). */
  snippet: string;
  /** ISO timestamp the message was received. */
  receivedAt: string;
  /** Whether the message is currently unread. */
  unread: boolean;
}

export type GmailSnippetsResponse = GoogleSnippetEnvelope<GmailSnippet>;

// ---- Gmail send (ADR-0006) -------------------------------------------

/** A unique sender address surfaced as a recipient suggestion. */
export interface GmailRecipientSuggestion {
  /** Display name from the From header; empty when only an address was present. */
  name: string;
  address: string;
  /** Most recent ISO timestamp the address was seen in the inbox. */
  lastSeenAt: string;
}

export type GmailRecipientSuggestionsResponse =
  GoogleSnippetEnvelope<GmailRecipientSuggestion>;

export interface GmailPrepareSendRequest {
  to: string;
  subject: string;
  /** Plain-text body. HTML and attachments are out of scope per ADR-0006. */
  text: string;
  /**
   * Optional reply context. When present, the outgoing send attaches
   * to the existing Gmail thread and adds In-Reply-To / References
   * headers. Plain-text + single-recipient constraints from ADR-0006
   * still apply.
   */
  replyTo?: GmailReplyContext;
}

export type GmailSendDraftState =
  /** Draft validated; approval pending. */
  | "prepared"
  /** Approval granted; not yet sent (transient). */
  | "approved"
  /** Approval denied or expired. */
  | "approval-denied"
  /** Sent successfully — providerMessageId populated. */
  | "sent"
  /** Send attempt failed upstream. */
  | "failed";

export interface GmailSendDraft {
  id: string;
  state: GmailSendDraftState;
  from: string;
  to: string;
  subject: string;
  /**
   * The exact body that will be sent. Returned to the client so the
   * approval surface can show it verbatim. Never logged or stored
   * in the audit log.
   */
  body: string;
  /** Character count of `body`; the audit log records this, not the body. */
  bodyLength: number;
  approvalId: string | null;
  preparedAt: string;
  updatedAt: string;
  /** Audit-entry id created when the draft was prepared. */
  preparedAuditId: string;
  /** Audit-entry id for the most recent state transition. */
  lastTransitionAuditId: string;
  /** Provider message id once `state === "sent"`. */
  providerMessageId: string | null;
  /** Why the send failed, when `state === "failed"`. Safe-for-display. */
  failureReason: string | null;
  /** Gmail thread id when this draft is a reply; null for a fresh send. */
  threadId: string | null;
}

export interface GmailPrepareSendResponse {
  draft: GmailSendDraft;
  /** Non-blocking warnings, e.g. "subject is empty; default applied". */
  warnings: string[];
  timestamp: string;
}

export interface GmailSendRequest {
  /** The prepared draft id returned by /api/google/gmail/prepare-send. */
  draftId: string;
  /**
   * The approval id created at prepare time. Required: the send route
   * returns 409 `approval_required` until the approval is granted.
   */
  approvalId: string;
}

export interface GmailSendResponse {
  draft: GmailSendDraft;
  /** True iff the message was accepted by Gmail. */
  sent: boolean;
  /** Audit-entry id for the send attempt. */
  auditId: string;
  /** Human-readable summary of what happened. */
  reason: string;
}

// ---- Google mutation surfaces (ADR-0009) -----------------------------
//
// Every mutating action class in ADR-0009 §2 follows the same
// `prepare → approval → execute` shape:
//
//   1. Client POSTs `<verb>/prepare` with the validated mutation
//      request and receives a `prepared` envelope carrying a
//      `prepareId` (server-side handle) and an `approvalId`.
//   2. Operator decides at the approval surface.
//   3. Client POSTs `<verb>` (no /prepare suffix) with `{ prepareId,
//      approvalId }`; on grant the action executes and the response
//      reflects the provider outcome. On deny/expire the response
//      reflects the rejection without touching Google.
//
// Approval-payload shapes describe what the operator sees in the
// approval card (ADR-0009 §3). They are NEVER replicated into the
// audit log — see ADR-0009 §5.

/** Common envelope for any prepared mutation; mirror of GmailSendDraft. */
export type GoogleMutationPrepareState =
  | "prepared"
  | "approval-denied"
  | "executed"
  | "failed";

export interface GoogleMutationPrepareEnvelope {
  /** Server-issued opaque id; the client returns this verbatim to /execute. */
  prepareId: string;
  state: GoogleMutationPrepareState;
  /** Approval that gates the execute call. */
  approvalId: string;
  preparedAt: string;
  updatedAt: string;
  /** Audit-entry id created at prepare time. */
  preparedAuditId: string;
  /** Audit-entry id for the most recent transition. */
  lastTransitionAuditId: string;
  /** Provider-side id once the action has executed; surface-specific. */
  providerResourceId: string | null;
  /** Why the execution failed when `state === "failed"`. Safe-for-display. */
  failureReason: string | null;
}

export interface GoogleMutationExecuteRequest {
  prepareId: string;
  approvalId: string;
}

export interface GoogleMutationExecuteEnvelope<T> {
  prepare: GoogleMutationPrepareEnvelope;
  executed: boolean;
  auditId: string;
  reason: string;
  /** Surface-specific outcome detail, or null on deny / failure. */
  result: T | null;
}

// ---- Gmail draft create ---------------------------------------------

export interface GmailDraftCreateRequest {
  to: string;
  subject: string;
  text: string;
}

export interface GmailDraftPreparePayload {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
}

export interface GmailDraftPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: GmailDraftPreparePayload;
  warnings: string[];
  timestamp: string;
}

export interface GmailDraftExecuteResult {
  draftId: string;
  messageId: string;
  threadId: string;
}

export type GmailDraftExecuteResponse =
  GoogleMutationExecuteEnvelope<GmailDraftExecuteResult>;

// ---- Gmail message label modify -------------------------------------

export interface GmailLabelModifyRequest {
  messageId: string;
  addLabelIds: string[];
  removeLabelIds: string[];
}

export interface GmailLabelModifyPreparePayload {
  messageId: string;
  currentLabelIds: string[];
  addLabelIds: string[];
  removeLabelIds: string[];
  /** Subject line of the target message, for the approval card. */
  subject: string;
}

export interface GmailLabelModifyPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: GmailLabelModifyPreparePayload;
  timestamp: string;
}

export interface GmailLabelModifyExecuteResult {
  messageId: string;
  labelIds: string[];
}

export type GmailLabelModifyExecuteResponse =
  GoogleMutationExecuteEnvelope<GmailLabelModifyExecuteResult>;

// ---- Gmail mark-as-read (low-risk, no approval) ---------------------

/**
 * Direct "mark as read" — removes the UNREAD label from a single Gmail
 * message. Low-risk + reversible, so the action bypasses the full
 * prepare → approval → execute mutation flow. Wired to the rail inline
 * button and the detail-view affordance so the operator can clear an
 * unread item without composing a reply.
 */
export interface GmailMarkReadResponse {
  state: "connected" | "disconnected" | "not-found";
  messageId: string;
  /** Labels Gmail reports after the modify. Empty on disconnected/not-found. */
  labelIds: string[];
  /** True iff the message still carries UNREAD (unexpected; surfaces as partial). */
  stillUnread: boolean;
  /** Audit entry id for the mark call. Empty on disconnected/not-found. */
  auditId: string;
  reason: string;
  timestamp: string;
}

// ---- Gmail message trash / delete -----------------------------------

export interface GmailMessageTrashRequest {
  messageId: string;
}

export interface GmailMessageTrashPreparePayload {
  messageId: string;
  subject: string;
  fromAddress: string;
  receivedAt: string;
}

export interface GmailMessageTrashPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: GmailMessageTrashPreparePayload;
  timestamp: string;
}

export interface GmailMessageTrashExecuteResult {
  messageId: string;
}

export type GmailMessageTrashExecuteResponse =
  GoogleMutationExecuteEnvelope<GmailMessageTrashExecuteResult>;

export interface GmailMessageDeleteRequest {
  messageId: string;
}

export interface GmailMessageDeletePreparePayload extends GmailMessageTrashPreparePayload {
  /** Warns: permanent delete bypasses trash. */
  warning: "permanent-delete";
}

export interface GmailMessageDeletePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: GmailMessageDeletePreparePayload;
  timestamp: string;
}

export interface GmailMessageDeleteExecuteResult {
  messageId: string;
}

export type GmailMessageDeleteExecuteResponse =
  GoogleMutationExecuteEnvelope<GmailMessageDeleteExecuteResult>;

// ---- Calendar event create / modify / delete -------------------------

export interface CalendarEventTimeInput {
  /** ISO datetime, e.g. "2026-05-14T15:00:00-07:00". */
  dateTime?: string;
  /** All-day date, e.g. "2026-05-14". Mutually exclusive with dateTime. */
  date?: string;
  /** Optional IANA tz name. */
  timeZone?: string;
}

export interface CalendarAttendeeContract {
  email: string;
  displayName?: string;
  /** True iff this attendee is Wasif. */
  self?: boolean;
}

export interface CalendarEventCreateRequest {
  summary: string;
  description?: string;
  location?: string;
  start: CalendarEventTimeInput;
  end: CalendarEventTimeInput;
  attendees?: CalendarAttendeeContract[];
}

export interface CalendarEventPreparePayload {
  /** Render-ready "before" view; null on create. */
  before: CalendarEventView | null;
  /** Render-ready "after" view; the change the operator approves. */
  after: CalendarEventView;
  /** Coarse summary, e.g. "title changed; attendees added". */
  structuralChangeSummary: string;
  /** True iff the event has attendees other than Wasif. */
  hasExternalAttendees: boolean;
  /** Risk tier the service classified this prepare at. */
  riskTier: "self-only" | "shared";
  /** Cancellation-notice warning for deletes. */
  cancellationWarning?: string;
}

export interface CalendarEventView {
  summary: string;
  description: string | null;
  location: string | null;
  start: CalendarEventTimeInput;
  end: CalendarEventTimeInput;
  /** Render-only: count of attendees; emails are NEVER in approval payload list — names only. */
  attendees: Array<{ displayName: string; self: boolean }>;
}

export interface CalendarEventCreatePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: CalendarEventPreparePayload;
  timestamp: string;
}

export interface CalendarEventExecuteResult {
  eventId: string;
  htmlLink: string | null;
}

export type CalendarEventCreateExecuteResponse =
  GoogleMutationExecuteEnvelope<CalendarEventExecuteResult>;

export interface CalendarEventModifyRequest {
  eventId: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: CalendarEventTimeInput;
  end?: CalendarEventTimeInput;
  attendees?: CalendarAttendeeContract[];
}

export interface CalendarEventModifyPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: CalendarEventPreparePayload;
  timestamp: string;
}

export type CalendarEventModifyExecuteResponse =
  GoogleMutationExecuteEnvelope<CalendarEventExecuteResult>;

export interface CalendarEventDeleteRequest {
  eventId: string;
}

export interface CalendarEventDeletePreparePayload {
  before: CalendarEventView;
  cancellationWarning: string;
  hasExternalAttendees: boolean;
}

export interface CalendarEventDeletePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: CalendarEventDeletePreparePayload;
  timestamp: string;
}

export type CalendarEventDeleteExecuteResponse =
  GoogleMutationExecuteEnvelope<{ eventId: string }>;

// ---- Drive create / update / rename / move / delete ------------------

export interface DriveFileCreateRequest {
  name: string;
  mimeType: string;
  /** Drive folder id under which to create the file. */
  parentId?: string;
  /** UTF-8 text content. Mutually exclusive with `bytesBase64`. */
  text?: string;
  /** Base64-encoded bytes for binary uploads. */
  bytesBase64?: string;
}

export interface DriveFileCreatePreparePayload {
  name: string;
  mimeType: string;
  parentId: string | null;
  /** Bytes the new file will contain. */
  size: number;
  /** Truncated text preview when mimeType is text-like. Empty for binaries. */
  contentPreview: string;
}

export interface DriveFileCreatePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DriveFileCreatePreparePayload;
  timestamp: string;
}

export interface DriveFileExecuteResult {
  fileId: string;
  name: string;
  webViewLink: string | null;
}

export type DriveFileCreateExecuteResponse =
  GoogleMutationExecuteEnvelope<DriveFileExecuteResult>;

export interface DriveFileUpdateContentRequest {
  fileId: string;
  mimeType: string;
  text?: string;
  bytesBase64?: string;
}

export interface DriveFileUpdateContentPreparePayload {
  fileId: string;
  name: string;
  mimeType: string;
  /** Size of current revision (bytes). */
  beforeSize: number | null;
  /** Size of new revision (bytes). */
  afterSize: number;
  /** Truncated text preview when text-like. Empty for binaries. */
  contentPreview: string;
}

export interface DriveFileUpdateContentPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DriveFileUpdateContentPreparePayload;
  timestamp: string;
}

export type DriveFileUpdateContentExecuteResponse =
  GoogleMutationExecuteEnvelope<DriveFileExecuteResult>;

export interface DriveFileRenameRequest {
  fileId: string;
  newName: string;
}

export interface DriveFileRenamePreparePayload {
  fileId: string;
  oldName: string;
  newName: string;
}

export interface DriveFileRenamePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DriveFileRenamePreparePayload;
  timestamp: string;
}

export type DriveFileRenameExecuteResponse =
  GoogleMutationExecuteEnvelope<DriveFileExecuteResult>;

export interface DriveFileMoveRequest {
  fileId: string;
  newParentId: string;
}

export interface DriveFileMovePreparePayload {
  fileId: string;
  name: string;
  oldParentIds: string[];
  newParentId: string;
}

export interface DriveFileMovePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DriveFileMovePreparePayload;
  timestamp: string;
}

export type DriveFileMoveExecuteResponse =
  GoogleMutationExecuteEnvelope<DriveFileExecuteResult>;

export interface DriveFileDeleteRequest {
  fileId: string;
}

export interface DriveFileDeletePreparePayload {
  fileId: string;
  name: string;
  parentIds: string[];
  mimeType: string;
  size: number | null;
  ownerNote: string;
  /** Always present: trash is not a durable recovery surface. */
  warning: "drive-trash-not-durable";
}

export interface DriveFileDeletePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DriveFileDeletePreparePayload;
  timestamp: string;
}

export type DriveFileDeleteExecuteResponse =
  GoogleMutationExecuteEnvelope<{ fileId: string }>;

// ---- Drive permission modify ----------------------------------------

export interface DrivePermissionAddInput {
  type: "user" | "group" | "domain" | "anyone";
  role: "owner" | "organizer" | "fileOrganizer" | "writer" | "commenter" | "reader";
  emailAddress?: string;
  domain?: string;
  allowFileDiscovery?: boolean;
}

export interface DrivePermissionRoleChange {
  permissionId: string;
  newRole: DrivePermissionAddInput["role"];
}

export interface DrivePermissionModifyRequest {
  fileId: string;
  add: DrivePermissionAddInput[];
  /** Permission ids to remove. */
  remove: string[];
  updateRoles: DrivePermissionRoleChange[];
  sendNotificationEmail?: boolean;
}

export interface DrivePermissionDiff {
  /** Principals being added. Email IS surfaced because the ACL records it anyway. */
  added: Array<{
    type: DrivePermissionAddInput["type"];
    role: DrivePermissionAddInput["role"];
    principal: string;
  }>;
  /** Principals being removed (by current permission id + render label). */
  removed: Array<{ permissionId: string; principal: string; role: string }>;
  /** Role changes. */
  roleChanges: Array<{
    permissionId: string;
    principal: string;
    fromRole: string;
    toRole: string;
  }>;
  /** Link-share state transition, if any. */
  linkShareTransition: "none" | "enable-discoverable" | "enable-restricted" | "disable" | null;
}

export interface DrivePermissionModifyPreparePayload {
  fileId: string;
  fileName: string;
  diff: DrivePermissionDiff;
}

export interface DrivePermissionModifyPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DrivePermissionModifyPreparePayload;
  timestamp: string;
}

export interface DrivePermissionModifyExecuteResult {
  fileId: string;
  permissionCount: number;
}

export type DrivePermissionModifyExecuteResponse =
  GoogleMutationExecuteEnvelope<DrivePermissionModifyExecuteResult>;

// ---- Docs modify -----------------------------------------------------

/**
 * Opaque batchUpdate request — clients build the requests array per
 * the Google Docs API contract. The backend validates that each
 * request is JSON-serializable and computes the structural-change
 * summary for the approval card.
 */
export interface DocsDocumentModifyRequest {
  documentId: string;
  requests: Array<Record<string, unknown>>;
}

export interface DocsDocumentModifyPreparePayload {
  documentId: string;
  title: string;
  /** Render-ready structural summary, e.g. "1 paragraph added; 2 modified". */
  structuralChangeSummary: string;
  /** Count of `requests` entries the operator is approving. */
  requestCount: number;
  /** SHA-256 of the canonicalized current body — same value goes to audit. */
  beforeContentHash: string;
}

export interface DocsDocumentModifyPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: DocsDocumentModifyPreparePayload;
  timestamp: string;
}

export interface DocsDocumentModifyExecuteResult {
  documentId: string;
  replyCount: number;
  /** SHA-256 of the canonicalized body after the modify lands. */
  afterContentHash: string;
}

export type DocsDocumentModifyExecuteResponse =
  GoogleMutationExecuteEnvelope<DocsDocumentModifyExecuteResult>;

// ---- Contacts create / modify / delete -------------------------------

export interface ContactContractEmail {
  value: string;
  type?: string;
}

export interface ContactContractPhone {
  value: string;
  type?: string;
}

export interface ContactContractOrg {
  name?: string;
  title?: string;
}

export interface ContactView {
  resourceName: string | null;
  givenName: string;
  familyName: string;
  emails: ContactContractEmail[];
  phoneNumbers: ContactContractPhone[];
  organizations: ContactContractOrg[];
  notes: string | null;
}

export interface ContactCreateRequest {
  givenName?: string;
  familyName?: string;
  emails?: ContactContractEmail[];
  phoneNumbers?: ContactContractPhone[];
  organizations?: ContactContractOrg[];
  notes?: string;
}

export interface ContactCreatePreparePayload {
  /** Note: low-risk per ADR-0009 §2; preview still shown for parity. */
  after: ContactView;
}

export interface ContactCreatePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: ContactCreatePreparePayload;
  timestamp: string;
}

export interface ContactExecuteResult {
  resourceName: string;
  displayName: string;
}

export type ContactCreateExecuteResponse =
  GoogleMutationExecuteEnvelope<ContactExecuteResult>;

export interface ContactModifyRequest {
  resourceName: string;
  givenName?: string;
  familyName?: string;
  emails?: ContactContractEmail[];
  phoneNumbers?: ContactContractPhone[];
  organizations?: ContactContractOrg[];
  notes?: string;
}

export interface ContactModifyPreparePayload {
  resourceName: string;
  before: ContactView;
  after: ContactView;
}

export interface ContactModifyPrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: ContactModifyPreparePayload;
  timestamp: string;
}

export type ContactModifyExecuteResponse =
  GoogleMutationExecuteEnvelope<ContactExecuteResult>;

export interface ContactDeleteRequest {
  resourceName: string;
}

export interface ContactDeletePreparePayload {
  resourceName: string;
  before: ContactView;
  /** Permanent delete; no undo. */
  warning: "permanent-delete";
}

export interface ContactDeletePrepareResponse {
  prepare: GoogleMutationPrepareEnvelope;
  payload: ContactDeletePreparePayload;
  timestamp: string;
}

export type ContactDeleteExecuteResponse =
  GoogleMutationExecuteEnvelope<{ resourceName: string }>;

export interface CalendarEventSnippet {
  id: string;
  summary: string;
  /** ISO 8601 start (date-time or all-day). */
  start: string;
  end: string;
  /** True iff the event is an all-day block. */
  allDay: boolean;
  /** Short location preview, truncated to ~80 chars. Empty when absent. */
  locationPreview: string;
  /** True iff the event has attendees other than Wasif. Attendees themselves never returned. */
  hasAttendees: boolean;
}

export type CalendarSnippetsResponse = GoogleSnippetEnvelope<CalendarEventSnippet>;

export interface DriveFileSnippet {
  id: string;
  name: string;
  mimeType: string;
  /** ISO timestamp of the most recent modification. */
  modifiedAt: string;
  /** A web link the user can open. Never an internal-only URL. */
  webViewLink: string | null;
}

export type DriveSnippetsResponse = GoogleSnippetEnvelope<DriveFileSnippet>;

// ---------- Google detail (single-item) reads -------------------------
//
// The list endpoints return minimised snippets. When Wasif selects an
// item in the workspace UI, the frontend asks for a single-item
// detail via the `/api/google/<surface>/<verb>/:id` endpoint. Detail
// shapes still respect the read-only minimisation rules:
//   - Gmail: body comes through as plain text only; HTML / attachments
//     are surfaced as metadata (mimetype, filename, size) but never
//     inlined as bytes.
//   - Calendar: attendees include display name + email + responseStatus
//     because the workspace UI displays them; the audit log still does
//     not log raw payloads.
//   - Drive: metadata only (no content fetch). A web link is returned
//     when the provider exposed one.

export interface GmailAttachmentMeta {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number | null;
}

export interface GmailMessageRecipient {
  name: string;
  address: string;
}

export interface GmailMessageDetail {
  id: string;
  threadId: string;
  /** Comes from the From header. */
  from: GmailMessageRecipient;
  /** Parsed To recipients. */
  to: GmailMessageRecipient[];
  /** Parsed Cc recipients (may be empty). */
  cc: GmailMessageRecipient[];
  subject: string;
  /** ISO timestamp (RFC-822 Date, falling back to internalDate). */
  receivedAt: string;
  /** True iff the UNREAD label is set. */
  unread: boolean;
  /** Plain-text body. Never raw HTML. May be empty when no text part exists. */
  bodyText: string;
  /** Short snippet from Gmail's `snippet` field. */
  snippet: string;
  /** Attachment metadata. Bytes are never inlined. */
  attachments: GmailAttachmentMeta[];
  /** Message-Id header value (used to thread replies). */
  messageIdHeader: string | null;
  /** References header value. */
  referencesHeader: string | null;
  /** Best-effort: count of messages in the same thread. */
  threadMessageCount: number;
}

export type GmailMessageDetailResponse =
  | {
      state: "connected";
      message: GmailMessageDetail;
      fetchedAt: string;
      scope: string;
      auditId: string;
    }
  | { state: "disconnected"; reason: string; timestamp: string }
  | { state: "not-found"; reason: string; timestamp: string };

export interface CalendarAttendeeDetail {
  email: string;
  displayName: string | null;
  self: boolean;
  responseStatus:
    | "needsAction"
    | "declined"
    | "tentative"
    | "accepted"
    | "unknown";
}

export interface CalendarEventDetail {
  id: string;
  summary: string;
  description: string | null;
  location: string | null;
  /** ISO 8601 start (date-time or all-day). */
  start: string;
  end: string;
  allDay: boolean;
  htmlLink: string | null;
  status: string | null;
  /** Best-effort attendee list with response status. */
  attendees: CalendarAttendeeDetail[];
  /** Detected conferencing link (Meet / Zoom / generic URL) when present. */
  meetingLink: string | null;
  /** Detected as organizer for Wasif; null when not inferable. */
  organizerEmail: string | null;
}

export type CalendarEventDetailResponse =
  | {
      state: "connected";
      event: CalendarEventDetail;
      fetchedAt: string;
      scope: string;
      auditId: string;
    }
  | { state: "disconnected"; reason: string; timestamp: string }
  | { state: "not-found"; reason: string; timestamp: string };

export interface DriveFileDetail {
  id: string;
  name: string;
  mimeType: string;
  /** Bytes when the provider reported it. */
  size: number | null;
  modifiedAt: string | null;
  webViewLink: string | null;
  /** Parent folder ids. */
  parents: string[];
  trashed: boolean;
}

export type DriveFileDetailResponse =
  | {
      state: "connected";
      file: DriveFileDetail;
      fetchedAt: string;
      scope: string;
      auditId: string;
    }
  | { state: "disconnected"; reason: string; timestamp: string }
  | { state: "not-found"; reason: string; timestamp: string };

/**
 * Optional threading context for `prepareSend`. When present, the
 * outgoing message includes `In-Reply-To` + `References` headers and a
 * `threadId` so Gmail attaches the reply to the original thread. The
 * fields are still validated as plain-text + single-recipient per
 * ADR-0006; reply threading does not loosen the bounded blast radius.
 */
export interface GmailReplyContext {
  /** Gmail thread id to attach the reply to. */
  threadId: string;
  /** RFC-822 Message-Id of the message being replied to. */
  inReplyToMessageId: string;
  /** Prior References header value (may be empty). */
  references: string | null;
  /**
   * Optional Gmail message id (internal id, not the Message-Id header)
   * of the email being replied to. When supplied, a successful send
   * triggers a follow-up `users.messages.modify` to remove the UNREAD
   * label so the original message no longer appears in the unread view.
   * Mark-as-read is a best-effort side effect: a failure here does not
   * fail the send, but it is recorded in `GmailSendResponse.reason`
   * and a separate audit entry.
   */
  sourceMessageId?: string;
}

// ---------- Gmail draft suggestion (ADR-0011) -------------------------

export interface GmailDraftSuggestRequest {
  /** Gmail message id to reply to. Backend re-reads via gmail.modify. */
  messageId: string;
  /**
   * Optional steering hint from Wasif. Free-form text. Capped server-
   * side. Never logged into the audit entry.
   */
  userHint?: string;
  /**
   * Optional existing draft body the user wants modified (ADR-0015).
   * When present, the backend switches the system prompt to
   * "rewrite this draft per the hint" rather than "draft from
   * scratch." Plain-text only; capped server-side; never written to
   * the audit log (only character length is recorded). Same trust
   * class as `userHint` — user-authored content, not an upstream
   * read of inbox body.
   */
  currentDraft?: string;
}

/**
 * Successful suggestion response. Carries the generated body, the
 * model id, latency, and audit id. The original message body and
 * the generated body are never written to the audit log — only
 * character lengths.
 */
export interface GmailDraftSuggestResponse {
  /** Generated plain-text reply body. */
  body: string;
  /** Model id the provider actually served. */
  model: string;
  /** Provider id (e.g. "openai"). */
  provider: string;
  /** Round-trip latency in ms. */
  latencyMs: number;
  /** Audit entry id for the suggestion call. */
  auditId: string;
  /** ISO timestamp the suggestion was produced. */
  timestamp: string;
}

// ---------- Drive preview (ADR-0011 follow-up) ------------------------

export type DriveFilePreviewKind =
  /** Plain text / markdown / source files. */
  | "text"
  /** Google Doc exported to plain text. */
  | "google-doc"
  /** Google Sheet — small CSV export. */
  | "google-sheet-csv"
  /** Render unsupported; show metadata only. */
  | "unsupported";

export interface DriveFilePreview {
  fileId: string;
  name: string;
  mimeType: string;
  kind: DriveFilePreviewKind;
  /** True iff the response body was truncated to fit the size cap. */
  truncated: boolean;
  /** Size of the preview body in bytes. */
  byteSize: number;
  /** Preview body (UTF-8). Empty when `kind === "unsupported"`. */
  text: string;
}

export type DriveFilePreviewResponse =
  | {
      state: "connected";
      preview: DriveFilePreview;
      fetchedAt: string;
      scope: string;
      auditId: string;
    }
  | { state: "disconnected"; reason: string; timestamp: string }
  | { state: "not-found"; reason: string; timestamp: string }
  | { state: "unsupported"; reason: string; mimeType: string; timestamp: string };

// ---------- Job boards (ADR-0005, Greenhouse / Lever / Ashby) ---------

/** Stable identifier per supported provider. Extending requires an ADR. */
export type JobProviderId = "greenhouse" | "lever" | "ashby";

/** Connection / readiness state for a single job-board provider. */
export type JobProviderState =
  | "ready" // Provider can return listings (fixture or live).
  | "degraded" // Provider reachable but partial; falling back to fixtures.
  | "fixture-only" // Live fetch disabled; only fixtures are exposed.
  | "error";

/**
 * Whether the backend is configured to attempt live public-API reads
 * for this provider, or stays on its bundled fixtures. Live mode never
 * authorizes a write; it only authorizes read-only public listings.
 */
export type JobProviderMode = "fixture" | "live";

export interface JobProviderStatus {
  id: JobProviderId;
  displayName: string;
  state: JobProviderState;
  mode: JobProviderMode;
  /** Public board / company slug used for live reads when `mode === "live"`. */
  liveBoardSlug: string | null;
  /** Human-readable reason for the current state. Never includes secrets. */
  notes: string;
  /** Whether read-only listing calls are currently authorized. */
  listingsAuthorized: boolean;
  /** Submission is always gated by a fresh approval; this is informational. */
  submissionsAuthorized: false;
}

export interface JobProviderStatusResponse {
  providers: JobProviderStatus[];
  /** True iff at least one provider is `ready` or `fixture-only`. */
  anyReady: boolean;
  /** ISO timestamp the snapshot was produced. */
  timestamp: string;
}

/** Minimised, safe-for-display job listing. Never includes raw payloads. */
export interface JobListing {
  /** Provider-prefixed id: `${provider}:${external_id}`. */
  id: string;
  provider: JobProviderId;
  /** Provider's own id, kept for detail fetches. */
  externalId: string;
  title: string;
  company: string;
  /** Free-form location string (e.g. "Remote · US", "New York, NY"). */
  location: string;
  /** Optional team / department label. */
  team: string | null;
  /** Optional employment type (full-time, contract, intern …). */
  employmentType: string | null;
  /** URL to the public posting. Always opens in a new tab on the client. */
  url: string;
  /** ISO timestamp from the provider when available. */
  postedAt: string | null;
  /** Short non-personalised summary, truncated to ~280 chars. */
  summary: string;
  /**
   * Structured compensation range, when the provider exposed one in a
   * dedicated field (Greenhouse `metadata` pay entry, Lever
   * `salaryRange`, Ashby `compensation`). The canonical-jobs repo
   * promotes this onto the canonical row; when it is null, a regex
   * fallback may still extract a range from `summary`.
   */
  compensation: JobCompensation | null;
  /** True iff this listing came from a bundled fixture instead of a live fetch. */
  fixture: boolean;
}

export interface JobListingsResponse {
  listings: JobListing[];
  /** Whether any listing in this response was fetched live. */
  liveFetchUsed: boolean;
  timestamp: string;
}

export interface JobDetail extends JobListing {
  /** Plain-text description (markdown allowed); never raw HTML. */
  descriptionMarkdown: string;
  /**
   * Rich description in HTML form, as the provider serves it (with
   * entities decoded once at the API boundary). The frontend runs
   * this through its allowlist sanitizer before rendering. Empty
   * when the provider exposed only plain text or markdown.
   *
   * The backend MUST NOT trust this string for any logic — it is
   * passthrough content destined exclusively for the sanitized
   * renderer.
   */
  descriptionHtml: string;
  /** Provider-declared custom questions if exposed (Greenhouse only today). */
  customQuestions: JobCustomQuestion[];
  /** True iff the provider's API exposed an `apply_url` for hand-off. */
  hasApplyUrl: boolean;
  /**
   * Bullet-style responsibilities, when the provider listing supplied a
   * structured "what you'll do" section. Empty when the provider posted
   * a free-form description. Plain text only — never HTML.
   */
  responsibilities: string[];
  /**
   * Bullet-style requirements / qualifications, when the provider
   * listing supplied a structured "what we look for" section. Empty
   * when not available. Plain text only — never HTML.
   */
  requirements: string[];
}

export interface JobCustomQuestion {
  id: string;
  label: string;
  /** "text", "textarea", "select", "checkbox", "file". */
  kind: "text" | "textarea" | "select" | "checkbox" | "file";
  required: boolean;
  /** Provided choices when `kind === "select"`. */
  options: string[];
}

export interface JobDetailResponse {
  job: JobDetail;
  timestamp: string;
}

// ---- Application package ---------------------------------------------

export type WorkAuthStatus =
  /** Eligible to work without sponsorship. */
  | "authorized"
  /** Will require sponsorship now or in the future. */
  | "requires-sponsorship"
  /** Prefer not to say. */
  | "decline-to-state";

export interface ApplicantContact {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  /** City / region freeform; never a precise address. */
  location: string | null;
  /** Optional public profile URLs. */
  linkedinUrl: string | null;
  portfolioUrl: string | null;
  githubUrl: string | null;
}

/**
 * Reference to a document held outside this process. The runtime
 * Drive / file-store resolves the reference at submission time; the
 * application package never inlines binary content.
 */
export interface ApplicationDocumentRef {
  /** Stable id assigned by the file-store (Drive id, local-fixture id, …). */
  id: string;
  /** "drive" | "local-fixture" | "uploaded". */
  source: "drive" | "local-fixture" | "uploaded";
  /** Display name (`Resume - Wasif.pdf`). */
  name: string;
  /** MIME type. */
  mimeType: string;
  /** Optional web link the operator can open. */
  webViewLink: string | null;
}

export interface ApplicationEeoFields {
  /** Self-identified gender; "decline" preserves user intent. */
  gender: "woman" | "man" | "nonbinary" | "decline" | null;
  /** Race / ethnicity using site-provided categories where possible. */
  raceEthnicity: string | null;
  /** Veteran status per US EEOC categories. */
  veteranStatus:
    | "protected-veteran"
    | "not-protected-veteran"
    | "decline"
    | null;
  /** Disability status per US EEOC categories. */
  disabilityStatus: "yes" | "no" | "decline" | null;
}

export interface CustomAnswer {
  /** Matches a `JobCustomQuestion.id` from the detail payload. */
  questionId: string;
  label: string;
  /** Stringified answer; arrays collapse to comma-joined strings. */
  value: string;
}

/** Inputs the operator supplies when preparing an application. */
export interface ApplicationPreparationRequest {
  /** `${provider}:${externalId}` — must reference a known listing. */
  jobId: string;
  contact: ApplicantContact;
  /** Reference to the resume document. Null only when explicitly skipped. */
  resume: ApplicationDocumentRef | null;
  /** Reference to the cover letter document, when provided. */
  coverLetter: ApplicationDocumentRef | null;
  workAuthorization: WorkAuthStatus;
  /** Free-form preferred-location string distinct from the contact location. */
  preferredLocation: string | null;
  /** Answers to provider-declared custom questions. */
  customAnswers: CustomAnswer[];
  /** "linkedin", "referral:wasif-friend", "company-website", … */
  source: string | null;
  /** Internal referral name + email if provided. */
  referral: {
    name: string;
    email: string;
  } | null;
  eeo: ApplicationEeoFields | null;
  /** Explicit consent that the operator has reviewed the package. */
  consent: {
    /** Must be true to advance past prepare. */
    reviewed: boolean;
    /** Must be true for any submission step to even be requested. */
    authorizesSubmission: boolean;
  };
}

export type ApplicationPackageState =
  /** Prepared locally; awaiting operator review or approval. */
  | "prepared"
  /** Approval issued, gate pending. */
  | "approval-pending"
  /** Operator denied submission via the approval surface. */
  | "approval-denied"
  /**
   * Fixture-mode terminal: submission stub recorded; no real wire
   * traffic was issued. The legacy state from the pre-ADR-0017 era;
   * still used whenever `JOB_BOARDS_LIVE` is off.
   */
  | "submission-deferred"
  /**
   * Live-mode terminal positive (ADR-0017): real provider POST returned
   * 2xx. The wire outcome rides on `ApplicationSubmissionResponse.wire`.
   */
  | "submitted"
  /**
   * Live-mode terminal negative (ADR-0017): real provider POST failed
   * (non-2xx, network error, or unparseable response). Operator can
   * retry from the rail or focus view.
   */
  | "submission-failed"
  /** Approval expired without decision. */
  | "approval-expired";

export interface ApplicationPackage {
  /** Backend-issued id; opaque to clients. */
  id: string;
  jobId: string;
  provider: JobProviderId;
  /** Snapshot of the listing at prep time — never refetched silently. */
  jobSnapshot: {
    title: string;
    company: string;
    url: string;
  };
  state: ApplicationPackageState;
  /** ISO timestamps. */
  preparedAt: string;
  updatedAt: string;
  /** Approval id once one has been issued. */
  approvalId: string | null;
  /** Audit-entry id created when the package was prepared. */
  preparedAuditId: string;
  /** Audit-entry id for the most recent state transition. */
  lastTransitionAuditId: string;
  /** True when the backend is in dummy/test mode and will not call providers. */
  dummyMode: boolean;
  /** Inputs as supplied. Resume + cover letter remain by-reference. */
  inputs: ApplicationPreparationRequest;
  /** Provider-shaped preview the operator can inspect before approving. */
  providerPreview: {
    /** "greenhouse:application" | "lever:application" | "ashby:application". */
    shape: string;
    /** Human-readable summary lines rendered in the approval surface. */
    summaryLines: string[];
  };
}

export interface ApplicationPackageResponse {
  package: ApplicationPackage;
  /** Non-blocking lint-style warnings (missing resume, no cover letter, …). */
  warnings: string[];
  timestamp: string;
}

export interface ApplicationSubmissionRequest {
  /**
   * Legacy acknowledgement field — retained for backwards
   * compatibility with the pre-ADR-0017 contract shape, but no
   * longer required to be `true`. Live wire submit (ADR-0017) is
   * gated server-side by `JOB_BOARDS_LIVE`, not by this field.
   */
  acknowledgeStub: true;
  /**
   * Optional approval id if one already exists for this package.
   * Retained for backwards compatibility; the ADR-0010 carve-out
   * means most callers omit this.
   */
  approvalId?: string;
}

/**
 * Wire-submit outcome (ADR-0017). Always populated on every
 * submission response; `attempted: false` for the fixture / dummy-
 * mode path where no network call was issued.
 */
export interface ApplicationWireOutcome {
  attempted: boolean;
  provider: JobProviderId | null;
  /** Short opaque label like `"greenhouse:embedded-apply"`. Never includes a token. */
  endpointShape: string | null;
  /** HTTP status on the wire response; `null` when no response was received. */
  httpStatus: number | null;
  /** Short safe-for-display reason. Always set. */
  reason: string;
}

export interface ApplicationSubmissionResponse {
  package: ApplicationPackage;
  /**
   * True iff a real provider POST landed with a 2xx response. False
   * in fixture mode AND on every wire failure (network, non-2xx,
   * unparseable). Inspect `wire` for the diagnostic detail.
   */
  submitted: boolean;
  /** Audit-entry id for the submission attempt. */
  auditId: string;
  /** Why submission completed the way it did. */
  reason: string;
  /** Structured wire-attempt outcome. Never logs raw response bodies. */
  wire: ApplicationWireOutcome;
}

export interface ApplicationsListResponse {
  packages: ApplicationPackage[];
  timestamp: string;
}

// ---- Canonical job model (cross-board dedup) -------------------------

/**
 * Optional compensation range, surfaced when a provider exposes it.
 * Free-form `display` string is what the UI renders; min/max/currency
 * are best-effort structured values when parseable.
 */
export interface JobCompensation {
  display: string;
  min: number | null;
  max: number | null;
  currency: string | null;
  period: "year" | "month" | "hour" | "unknown";
}

/**
 * A per-board sighting of a single real-world posting. A canonical
 * job may have 1..N sightings. The `id` here is the provider-prefixed
 * `JobListing.id` (`greenhouse:gh-447...`) — preserved so the existing
 * provider-detail / candidate-package routes still work.
 */
export interface JobSourceRef {
  provider: JobProviderId;
  externalId: string;
  jobId: string;
  url: string;
  fixture: boolean;
  applyUrl: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /**
   * Last-known reachability of `url` as determined by the backend's
   * best-effort HEAD probe. `null` when the URL has not yet been
   * checked (cold start, recently discovered, or fixture row — the
   * validator never probes fixtures). `false` when the most recent
   * probe returned a non-2xx/3xx status or timed out. The frontend
   * uses this to suppress an "Open original posting" link rather
   * than render a known-broken URL.
   */
  urlValid: boolean | null;
}

/**
 * Cross-board canonical job. A single real-world posting collapsed
 * across Greenhouse / Lever / Ashby. The dedup hash is derived from
 * a normalized (company, title, location) tuple — see
 * services/jobs/canonical.ts.
 */
export interface CanonicalJob {
  id: string;
  canonicalHash: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  team: string | null;
  employmentType: string | null;
  compensation: JobCompensation | null;
  summary: string;
  /** All board sightings, in first-seen order. */
  sources: JobSourceRef[];
  /** Provider whose listing seeded this canonical job. */
  primaryProvider: JobProviderId;
  /** Canonical apply URL — the primary provider's URL. */
  primaryUrl: string;
  postedAt: string | null;
  discoveredAt: string;
  updatedAt: string;
}

/**
 * Cross-cutting UI status for an apply attempt. Distinct from
 * `ApplicationPackageState`, which is the narrower internal state
 * machine for the approval-and-audit flow. The frontend renders this.
 */
export type JobApplicationStatus =
  /** No record exists; default for fresh canonical jobs. */
  | "available"
  /** Backend-side claim taken; work in progress. */
  | "applying"
  /** Submission fully staged — terminal positive outcome in this slice. */
  | "applied"
  /** Operator must intervene (missing field, denied approval, …). */
  | "needs_user_review"
  /**
   * Driver hit a CAPTCHA / login wall / MFA prompt mid-apply. Honest
   * surface for ADR-0018's browser-driver path: the row is paused with
   * a concrete blocker the operator must resolve manually.
   */
  | "needs_user_action"
  /** Unrecoverable error path. */
  | "failed"
  /** Deduplicated against a prior attempt; rarely surfaced. */
  | "skipped_duplicate";

/**
 * Stage in the one-click apply flow. Names map to the operator-facing
 * UI copy: "Opening application", "Filling form", etc.
 *
 *   preparing       — backend has accepted the click, validating prereqs.
 *   resolving_resume — looking up the resume on Drive (or applying the
 *                     operator override).
 *   packaging       — building the provider-shaped application package.
 *   submitting      — staging the submission with the audit log.
 *   submitted       — terminal positive: submission staged (§12-deferred).
 *   needs_review    — terminal: backend cannot proceed without operator help.
 *   failed          — terminal negative.
 *   uncertain       — terminal: backend can neither confirm nor deny.
 */
export type ApplicationProgressStage =
  | "preparing"
  | "resolving_resume"
  | "packaging"
  /** Browser navigated to a posting URL (ADR-0018). */
  | "navigating"
  /** Browser discovered the application form and is filling fields. */
  | "filling_form"
  /** Browser is attaching the resume / cover letter. */
  | "uploading_documents"
  | "submitting"
  | "submitted"
  | "needs_review"
  /** Terminal: CAPTCHA / anti-bot challenge blocked the apply. */
  | "captcha_blocked"
  /** Terminal: login wall or MFA prompt blocked the apply. */
  | "auth_blocked"
  | "failed"
  | "uncertain";

export type ApplicationProgressStatus =
  /** Step has finished successfully. Synonym of `passed`. */
  | "done"
  /** Step has finished successfully (used by the field-level runner). */
  | "passed"
  /** Step is currently running. UI animates this row. Synonym of `active`. */
  | "running"
  /** Step is currently running. */
  | "active"
  /** Step has not yet started. */
  | "pending"
  /** Step was reached and produced a terminal failure. */
  | "failed"
  /** Step was intentionally bypassed (e.g. §12-deferred submit). */
  | "skipped"
  /** Step needs Wasif to provide input before it can proceed. */
  | "requires_user_input"
  /** Step was reached and produced an uncertain outcome. */
  | "uncertain";

export interface ApplicationProgressStep {
  stage: ApplicationProgressStage;
  /** Short human-readable label rendered next to the indicator. */
  label: string;
  status: ApplicationProgressStatus;
  /** ISO timestamp the step transitioned into its current status. */
  at: string;
  /** Optional short safe-for-display note. Never logged into audit. */
  note?: string;
  /**
   * Optional structured detail for field-level steps (executor view).
   * `kind: "field"` carries a label and a display value the operator
   * sees in the live application log ("Entering email: w•••@gmail.com").
   * `kind: "action"` is a non-field stage (validation, redirect, etc.).
   */
  detail?: ApplicationStepDetail;
}

export type ApplicationStepDetail =
  | {
      kind: "field";
      /** Stable id derived from the provider's field name. */
      fieldId: string;
      /** Operator-facing label (e.g. "First name"). */
      fieldLabel: string;
      /** Safe-for-display value (masked where appropriate). */
      displayValue: string;
      /** True when the executor masked the value before recording. */
      redacted: boolean;
    }
  | {
      kind: "action";
      /** Stable id (e.g. "validate-server-response", "attach-resume"). */
      actionId: string;
    }
  | {
      /**
       * Browser-driver event (ADR-0018). Carries the URL host the driver
       * was operating against and a structured event id. The optional
       * `selector` carries the matched DOM selector for CAPTCHA / auth
       * blocks so the operator can see exactly what was detected. Raw
       * DOM bodies and field values never appear here.
       */
      kind: "browser";
      eventId: string;
      urlHost: string;
      selector?: string;
    };

/**
 * Outcome of the post-submit validation layer. Always honest:
 *
 *   - `verified`   — strong, externally-checkable signal of success
 *                    (a confirmation email matched, or a future
 *                    per-provider+account ADR returned a 200 with an
 *                    application id).
 *   - `unverified` — submission staged but no confirmation evidence
 *                    yet. UI says "Submitted but unverified."
 *   - `deferred`   — wire-level POST is §12-deferred at code level;
 *                    no real network traffic was issued.
 *   - `failed`     — execution produced a terminal error.
 *   - `unsupported`— validator unable to run (e.g. Gmail not connected).
 */
export type ApplicationValidationOutcome =
  | "verified"
  | "unverified"
  | "deferred"
  | "failed"
  | "unsupported";

export interface ApplicationValidationResult {
  outcome: ApplicationValidationOutcome;
  /** Short, safe-for-display reason. Always set. */
  reason: string;
  /** Where the verifier looked. Used by the UI to show which channels ran. */
  channelsChecked: ApplicationValidationChannel[];
  /** Optional matched evidence (e.g. confirmation email subject). */
  evidence: ApplicationValidationEvidence | null;
  /** ISO timestamp the validator produced this result. */
  at: string;
}

export type ApplicationValidationChannel =
  | "wire-level-submit"
  | "gmail-confirmation"
  /** Browser observed a confirmation page after submit (ADR-0018). */
  | "confirmation-page"
  | "provider-callback";

export interface ApplicationValidationEvidence {
  channel: ApplicationValidationChannel;
  /** Short headline ("Confirmation: Your application to Anthropic"). */
  headline: string;
  /** Optional ISO timestamp of the evidence (e.g. when the email arrived). */
  observedAt: string | null;
  /** Optional external id (provider's application id, Gmail message id). */
  externalId: string | null;
}

/**
 * Durable record of a single apply attempt against a canonical job.
 * One row per canonical_job_id (DB-level uniqueness). The same fields
 * present in `ApplicationPackage` remain available under `package`
 * for the approval and audit flows that already speak that shape.
 */
export interface ApplicationRecord {
  id: string;
  canonicalJobId: string;
  canonicalJob: CanonicalJob;
  status: JobApplicationStatus;
  /** Reason surfaced to the UI when status ∈ {failed, needs_user_review}. */
  statusReason: string | null;
  /** Snapshot at attempt time — never refetched silently. */
  package: ApplicationPackage;
  /** Approval id when one is active. */
  approvalId: string | null;
  /** Idempotency key the apply call submitted (or backend-issued). */
  idempotencyKey: string;
  /**
   * Ordered list of progress steps the backend recorded as it executed
   * the apply flow. Persisted with the row so the UI can replay the
   * progression after a refresh. Empty for `needs_user_review` rows
   * created without ever entering the submit flow.
   */
  progressSteps: ApplicationProgressStep[];
  /**
   * Final post-submit validation result. Set once the runner has
   * either confirmed or failed to confirm the submission. Null until
   * the runner reaches its validation stage; the UI shows
   * "Submitted but unverified" until this populates.
   */
  validation: ApplicationValidationResult | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/**
 * Compensation fit tier from the salary normaliser. Public so the UI
 * can render a chip without hand-coding the bucket strings.
 */
export type CompensationFit =
  | "confirmed_above_target"
  | "likely_above_target"
  | "unknown_salary_but_plausible"
  | "unknown_salary"
  | "below_target"
  | "clearly_too_low";

/**
 * Location classification. GTA-only for hybrid/on-site; remote
 * acceptable worldwide with Canada/USA preferred.
 */
export type LocationFit =
  | "remote_preferred"
  | "remote_acceptable"
  | "gta_hybrid_or_onsite"
  | "location_unclear"
  | "non_gta_onsite_reject";

/** Match tier the rail card colours itself with. */
export type JobMatchTier = "bullseye" | "strong" | "good" | "weak" | "reject";

export interface JobCompensationVerdict {
  fit: CompensationFit;
  cadUpperPerYear: number | null;
  cadMidpointPerYear: number | null;
  sourceCurrency: string | null;
  sourcePeriod: JobCompensation["period"];
  reasoning: string;
}

export interface JobLocationVerdict {
  fit: LocationFit;
  isRemote: boolean;
  inGta: boolean;
  reasoning: string;
}

/**
 * Structured score attached to every canonical job in the available
 * feed. The ranking engine produces this; the frontend renders it as a
 * tier chip, a list of tags, and a short summary.
 */
export interface JobMatchScore {
  score: number;
  tier: JobMatchTier;
  summary: string;
  reasons: string[];
  concerns: string[];
  tags: string[];
  compensation: JobCompensationVerdict;
  location: JobLocationVerdict;
}

/**
 * Canonical job plus the structured profile-aware match score. Keeps
 * every existing CanonicalJob field intact so unranked consumers can
 * ignore `match`.
 */
export interface ScoredCanonicalJob extends CanonicalJob {
  match: JobMatchScore;
}

export interface AvailableJobsResponse {
  /**
   * Canonical jobs not yet applied to (and not in a non-terminal apply
   * state). Always cross-board-deduplicated. Excludes jobs Wasif
   * dismissed via "not interested" (ADR-0013). Each row carries a
   * profile-aware `match` score; the array is sorted descending by
   * score with `reject`-tier rows filtered out by default.
   */
  jobs: ScoredCanonicalJob[];
  /** True iff at least one provider was successfully refreshed this call. */
  liveFetchUsed: boolean;
  /** Per-source-level status the UI can show as small badges. */
  providers: JobProviderStatus[];
  /** Total before applied-filter; useful for "X hidden — applied" copy. */
  discoveredCount: number;
  /** Number of canonical jobs hidden because Wasif already applied. */
  appliedCount: number;
  /** Number of canonical jobs hidden because Wasif dismissed them. */
  dismissedCount: number;
  /**
   * Number of canonical jobs hidden because a standing rule
   * (e.g. "block all from Company X") matched (ADR-0014).
   */
  standingRuleSuppressedCount: number;
  /**
   * Number of canonical jobs hidden because the ranking engine
   * produced a `reject` tier (junior, far-below-target comp, non-GTA
   * on-site, …).
   */
  rankRejectedCount: number;
  timestamp: string;
}

export interface ApplyCanonicalRequest {
  /**
   * Optional idempotency key. When the same key is passed twice with
   * the same canonical_job_id, the second call returns the existing
   * record instead of creating a new attempt. The backend also enforces
   * one-attempt-per-canonical-job via a DB unique constraint, so this
   * key is primarily for client-side retry safety.
   */
  idempotencyKey?: string;
  /**
   * Operator-supplied override of the auto-resolved resume. When
   * omitted the backend uses the best-detected Drive resume.
   */
  resume?: ApplicationDocumentRef | null;
}

export interface ApplyCanonicalResponse {
  record: ApplicationRecord;
  /** True iff this call created the record (vs returning an existing one). */
  created: boolean;
  /** Non-blocking warnings (no resume, missing required fields, …). */
  warnings: string[];
  /** Reason a non-terminal status was returned. */
  reason: string;
  timestamp: string;
}

export interface ApplicationRecordsResponse {
  records: ApplicationRecord[];
  timestamp: string;
}

// ---- Dismissed jobs (ADR-0013, "not interested") ---------------------

/**
 * Minimal label snapshot kept on the dismissal row so the history view
 * still renders something useful when the underlying canonical row has
 * been pruned (e.g. a provider stopped surfacing the posting).
 */
export interface DismissedJobSnapshot {
  title: string;
  company: string;
  location: string;
  primaryUrl: string;
}

/**
 * Durable "not interested" marker for a canonical job.
 *
 *   - `canonicalJob` is the live row when still present in the canonical
 *     store. `null` after the underlying posting has rotated out — the
 *     `snapshot` is the rendering fallback.
 *   - `canonicalHash` mirrors `CanonicalJob.canonicalHash` so a re-
 *     discovered duplicate (different provider, same identity) stays
 *     suppressed without requiring the canonical row id to be stable.
 *   - `reason` is operator-supplied free text, bounded server-side.
 */
export interface DismissedJob {
  id: string;
  canonicalJobId: string;
  canonicalHash: string;
  canonicalJob: CanonicalJob | null;
  snapshot: DismissedJobSnapshot;
  reason: string | null;
  dismissedAt: string;
}

export interface JobDismissRequest {
  /** Optional free-form reason. Capped server-side at 280 chars. */
  reason?: string | null;
}

export interface JobDismissResponse {
  dismissal: DismissedJob;
  /** Audit-entry id for the dismissal. */
  auditId: string;
  timestamp: string;
}

export interface JobRestoreResponse {
  /** Canonical job id that was restored. */
  canonicalJobId: string;
  /**
   * True iff the canonical job is still present in the canonical store
   * (i.e. the restore will let it reappear in the active feed). False
   * when the underlying posting has been pruned upstream — the audit
   * trail of the dismissal is still removed, but the row will not
   * resurface until the provider re-publishes the posting.
   */
  reappearsInFeed: boolean;
  /** Audit-entry id for the restore. */
  auditId: string;
  timestamp: string;
}

export interface DismissedJobsResponse {
  dismissals: DismissedJob[];
  timestamp: string;
}

// ---- Standing dismiss rules (ADR-0014) -------------------------------

/**
 * Currently the only supported kind is `"company"`, matched against
 * the normalized canonical company string (the same normalization the
 * cross-board dedup hash uses, so `"Acme, Inc."` and `"Acme"` collapse
 * to one rule). Extending the union requires an ADR.
 */
export type DismissRuleKind = "company";

/**
 * Durable "block all from X" rule for the active feed. Read-time
 * filter only — removing a rule lets the matching canonical rows
 * reappear immediately (no synthetic dismissals to clean up).
 */
export interface StandingDismissRule {
  id: string;
  kind: DismissRuleKind;
  /** Normalized form used for matching. Lowercase, stripped of suffixes. */
  matchValue: string;
  /** Original casing for the history view. Never used for matching. */
  displayValue: string;
  /** Optional free-form reason; bounded server-side to 280 chars. */
  reason: string | null;
  createdAt: string;
}

export interface CreateStandingDismissRuleRequest {
  kind: DismissRuleKind;
  /** Operator-supplied value. Normalized server-side. */
  value: string;
  reason?: string | null;
}

export interface CreateStandingDismissRuleResponse {
  rule: StandingDismissRule;
  /**
   * True iff this call created a fresh row; false when an equivalent
   * rule already existed (idempotent create).
   */
  created: boolean;
  /** Audit-entry id for the create. */
  auditId: string;
  /** Number of canonical jobs currently active that this rule will hide. */
  matchedActiveJobs: number;
  timestamp: string;
}

export interface DeleteStandingDismissRuleResponse {
  ruleId: string;
  /** Audit-entry id for the delete. */
  auditId: string;
  timestamp: string;
}

export interface StandingDismissRulesResponse {
  rules: StandingDismissRule[];
  timestamp: string;
}

// ---- Candidate package (apply-flow review) ---------------------------

/**
 * Server-built draft a user can review and edit before calling
 * `/applications/prepare`. Contains the auto-resolved Wasif profile
 * plus a best-effort resume reference from Drive (when authorized).
 * The frontend's "Apply" button asks for this first so the review
 * screen has something concrete to show; it is NOT a prepared
 * package and never reaches a third party.
 */
export interface CandidatePackageResponse {
  jobId: string;
  job: JobDetail;
  /** Recommended `prepare` request body — frontend may edit before submit. */
  recommendedPreparation: ApplicationPreparationRequest;
  /** Document refs detected in Drive that look like resumes. */
  resumeCandidates: ApplicationDocumentRef[];
  /** True iff Drive was actually queried (vs disconnected). */
  driveLookupAttempted: boolean;
  /** Reason Drive was skipped, when applicable. */
  driveLookupNote: string;
  /** Missing required answers (e.g. unanswered required custom questions). */
  missingRequiredFields: string[];
  /** Whether this slice's submission stays in test/handoff mode. */
  testMode: boolean;
  /** One-line summary of what submission will do (handoff vs real). */
  submissionMode:
    | "handoff-only"      // CLAUDE.md §12 — never POSTs; user submits manually
    | "test-mode"         // future sandbox mode (not enabled in this slice)
    | "live";             // future authorized provider+account pairing
  timestamp: string;
}

// ---------- Audit (scaffolding) ---------------------------------------

export type AuditOutcome =
  | "success"
  | "failure"
  | "denied"
  | "partial"
  | "timed-out";

export interface AuditEntry {
  id: string;
  timestamp: string;
  /** Acting agent / surface (e.g. "backend.routes.chat"). */
  actor: string;
  /** Action class executed. */
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  target: string;
  outcome: AuditOutcome;
  /** Approval id if this action required an approval. */
  approvalId?: string;
  /** Structured, redacted detail. Never raw credentials or full sensitive payloads. */
  detail: Record<string, unknown>;
}

export interface AuditListResponse {
  entries: AuditEntry[];
  /** Total entries currently held in the buffer (may be more than returned). */
  total: number;
  /** Foundation slice: in-memory only. See ADR-0002 / ADR-0003. */
  durable: boolean;
  timestamp: string;
}

// ---------- Banking (ADR-0008, CIBC via Plaid-style provider) ---------

/**
 * Stable identifier per supported banking provider. Adding one
 * requires an ADR. `mock` is reserved for fixtures/tests and clearly
 * labeled as such in the UI — never shown as real data.
 */
export type BankingProviderId = "plaid" | "flinks" | "mock";

/** Whether the configured provider can currently authenticate. */
export type BankingConfigurationState =
  | "not-configured" // provider not selected / no credentials
  | "missing-token" // provider creds present, no access token yet
  | "ready"; // credentials present and at least one access token loaded

/**
 * Account subtype categories Waz cares about for the home-page card.
 * Provider-specific subtypes (e.g. Plaid's "checking", "savings",
 * "credit card") are mapped onto these.
 */
export type BankAccountKind =
  | "chequing"
  | "savings"
  | "credit-card"
  | "loan"
  | "investment"
  | "other";

export interface BankAccount {
  /** Provider id this account came from. */
  provider: BankingProviderId;
  /** Provider-side id. Treated as sensitive (used to fetch balances). */
  providerAccountId: string;
  /** Stable Waz-side id; opaque to clients. */
  id: string;
  /** Institution display name (e.g. "CIBC"). */
  institutionName: string;
  /** Account display name (e.g. "Smart Chequing"). */
  accountName: string;
  /** Provider-reported account type (e.g. "depository", "credit"). */
  accountType: string;
  /** Provider-reported subtype mapped onto Waz's kind. */
  kind: BankAccountKind;
  /** Last 4 digits if provider exposed them; never the full PAN/account. */
  mask: string | null;
  /** ISO 4217. Defaults to "CAD" for CIBC. */
  currency: string;
  /** True for credit cards / lines of credit. */
  isCredit: boolean;
  /** True for chequing / savings / depository. */
  isDebitOrChequing: boolean;
  /** Human-friendly display string the UI may use. */
  displayName: string;
}

export interface AccountBalance {
  accountId: string;
  /** Funds available to spend right now. May be null for credit lines. */
  availableBalance: number | null;
  /** Current balance (negative on credit cards = amount owed). */
  currentBalance: number | null;
  /** Credit limit. Populated for credit cards / lines of credit only. */
  creditLimit: number | null;
  /** Outstanding debt (positive number). Populated for credit accounts. */
  outstandingDebt: number | null;
  currency: string;
  asOf: string;
}

export interface BankTransaction {
  accountId: string;
  /** Provider-side transaction id. */
  transactionId: string;
  /** Merchant / description, minimised. */
  name: string;
  /** Signed amount: negative for inflow, positive for outflow. */
  amount: number;
  currency: string;
  /** ISO date (yyyy-mm-dd). */
  date: string;
  /** True iff the transaction has not yet posted. */
  pending: boolean;
  /** Top-level category if the provider exposed one. */
  category: string | null;
}

export interface BankingHealth {
  /** Which provider is wired in (or "mock"/"none" when disabled). */
  provider: BankingProviderId | "none";
  /** Configuration state, independent of network calls. */
  configuration: BankingConfigurationState;
  /** Did the most recent token-load succeed. */
  authenticated: boolean;
  /** At least one account is linked. */
  linked: boolean;
  /** ISO timestamp of the most recent successful balance sync. */
  lastSuccessfulSync: string | null;
  /** Most recent failure category (never includes raw upstream payloads). */
  lastErrorType:
    | "none"
    | "configuration"
    | "missing-token"
    | "upstream"
    | "auth"
    | "timeout"
    | "unknown";
  /** Safe-for-display reason. Never includes secrets or full payloads. */
  lastErrorMessageSafe: string | null;
  /**
   * Whether money-movement (transfers, bill payments) is enabled.
   * Always false in this slice. See root CLAUDE.md §12 and ADR-0008.
   */
  moneyMovementEnabled: false;
  /** ADR that authorizes the current behaviour. */
  authorizingAdr: string;
  /** ISO timestamp of this response. */
  timestamp: string;
}

export type BankingHealthResponse = BankingHealth;

export interface BankingAccountsResponse {
  /** Always empty when `health.configuration !== "ready"`. */
  accounts: BankAccount[];
  health: BankingHealth;
  timestamp: string;
}

/**
 * Compact summary for the home-page banking card. Picks the most
 * relevant chequing account and the most relevant credit card; the
 * card never tries to itemise every account.
 */
export interface BankingSummary {
  institutionName: string;
  /** Primary debit / chequing account, or null when none linked. */
  debit: {
    account: BankAccount;
    balance: AccountBalance;
  } | null;
  /** Primary credit card, or null when none linked. */
  credit: {
    account: BankAccount;
    balance: AccountBalance;
  } | null;
  /** Recent purchases — outflow only, capped at the configured window. */
  recentPurchases: {
    /** Number of transactions in the window. */
    count: number;
    /** Sum of outflows in `currency`. */
    totalOutflow: number;
    currency: string;
    /** Days of history the window covers. */
    windowDays: number;
    /** Up to 5 most recent purchases, name+amount only. */
    items: Array<Pick<BankTransaction, "transactionId" | "name" | "amount" | "currency" | "date">>;
  } | null;
  /** ISO timestamp the summary was assembled. */
  asOf: string;
}

export interface BankingSummaryResponse {
  summary: BankingSummary | null;
  health: BankingHealth;
  timestamp: string;
}

// ---------- User preferences (ADR-0015) -------------------------------

/**
 * Source of a durable preference write:
 *   - `user`     — explicit instruction from Wasif (typed / spoken).
 *   - `inferred` — derived by Waz from observed behaviour; needs
 *                  confirmation before it's used to shape sends.
 *   - `system`   — set by app boot from config (rare; reserved).
 */
export type PreferenceSource = "user" | "inferred" | "system";

export interface UserPreference {
  /** Stable, dotted key. Last write wins. */
  key: string;
  /** JSON-decoded value. Free-form per key. */
  value: unknown;
  /** Where this preference came from. */
  source: PreferenceSource;
  /** Human-readable label for inspection. May be empty. */
  note: string;
  /** ISO timestamp of the most recent write. */
  updatedAt: string;
}

export interface UserPreferencesResponse {
  preferences: UserPreference[];
  timestamp: string;
}

export interface SetUserPreferenceRequest {
  /** JSON-encodable value. Validated server-side per key shape. */
  value: unknown;
  /** Defaults to `user` when omitted. */
  source?: PreferenceSource;
  /** Optional human note ("min comp 250K CAD, annual"). */
  note?: string;
}

export interface SetUserPreferenceResponse {
  preference: UserPreference;
  auditId: string;
  timestamp: string;
}

export interface DeleteUserPreferenceResponse {
  key: string;
  deleted: boolean;
  auditId: string;
  timestamp: string;
}

export interface BankingTransactionsResponse {
  transactions: BankTransaction[];
  /** Days of history covered. */
  windowDays: number;
  health: BankingHealth;
  timestamp: string;
}

// ---------- Phone (read-only context + outbound SMS) ------------------
//
// The Phone integration adds permissioned visibility into recent
// messages, device status, location, and installed-app metadata,
// plus an outbound `phone.message.send` flow. Every read is
// audit-logged; every send requires either an explicit user click
// against a configured outbound provider (Twilio-style) or a future
// companion Mobile Bridge agent. There is no scraping, screen
// capture, or implicit interception — the integration is opt-in
// and revocable (root CLAUDE.md §5).

export type PhoneProviderId = "mock" | "twilio" | "mobile-bridge" | "none";

export type PhonePermissionId =
  | "messages.read"
  | "messages.send"
  | "location.read"
  | "apps.read"
  | "device.status";

/** Per-permission state surfaced on the home page and detail panel. */
export interface PhonePermissionState {
  id: PhonePermissionId;
  label: string;
  /** Whether the permission has been granted on the device side. */
  granted: boolean;
  /** Short, safe-for-display reason for the current state. */
  reason: string;
}

export interface PhoneProviderStatus {
  provider: PhoneProviderId;
  /** Display label for the provider. */
  displayName: string;
  /** True when the underlying provider is reachable and connected. */
  connected: boolean;
  /** Last successful sync time, when known. */
  lastSyncAt: string | null;
  /** Per-capability permission states. */
  permissions: PhonePermissionState[];
  /** Short, safe-for-display note. Never includes secrets. */
  note: string;
}

export interface TextMessageContact {
  /** Display name for the other party, when available. */
  displayName: string | null;
  /** E.164 number, masked except for the last 4 when sensitive. */
  phoneNumberMasked: string;
}

export type TextMessageDirection = "incoming" | "outgoing";

export interface TextMessage {
  id: string;
  direction: TextMessageDirection;
  contact: TextMessageContact;
  /** Short body preview — no attachments or media bytes. */
  bodyPreview: string;
  /** Truncation marker when bodyPreview was clipped. */
  truncated: boolean;
  receivedAt: string;
  /** SMS+MMS read state. Null when unknown. */
  read: boolean | null;
}

export interface PhoneLocationSnapshot {
  capturedAt: string;
  /** Coarse label — "home", "near work", "in transit", etc. */
  coarseLabel: string;
  /** Optional precise lat/lon; omitted unless precise sharing is enabled. */
  preciseLat: number | null;
  preciseLng: number | null;
  /** Accuracy radius in meters when known. */
  accuracyMeters: number | null;
}

export interface InstalledApp {
  id: string;
  name: string;
  /** "communication", "productivity", … */
  category: string | null;
  lastOpenedAt: string | null;
}

export interface DeviceStatus {
  model: string | null;
  osVersion: string | null;
  batteryPercent: number | null;
  batteryState: "charging" | "discharging" | "unknown";
  onWifi: boolean | null;
  onCellular: boolean | null;
  lastSeenAt: string | null;
  doNotDisturb: boolean | null;
}

export interface PhoneSummary {
  unreadCount: number;
  lastMessage: TextMessage | null;
  device: Pick<
    DeviceStatus,
    "batteryPercent" | "batteryState" | "doNotDisturb" | "lastSeenAt"
  > | null;
  location: { coarseLabel: string; capturedAt: string } | null;
}

export interface PhoneSummaryResponse {
  status: PhoneProviderStatus;
  summary: PhoneSummary | null;
  timestamp: string;
}

export interface PhoneMessagesResponse {
  status: PhoneProviderStatus;
  messages: TextMessage[];
  windowSize: number;
  timestamp: string;
}

export interface PhoneLocationResponse {
  status: PhoneProviderStatus;
  location: PhoneLocationSnapshot | null;
  timestamp: string;
}

export interface PhoneAppsResponse {
  status: PhoneProviderStatus;
  apps: InstalledApp[];
  timestamp: string;
}

export interface PhoneDeviceStatusResponse {
  status: PhoneProviderStatus;
  device: DeviceStatus | null;
  timestamp: string;
}

export interface SendMessageRequest {
  /**
   * Recipient phone number. Must already be in E.164 form. Server
   * rejects malformed numbers before any provider call.
   */
  toPhoneNumber: string;
  toDisplayName?: string;
  /** Plain-text body. No HTML, no attachments in this slice. */
  body: string;
}

export interface SendMessageResult {
  auditId: string;
  providerMessageId: string | null;
  state: "sent" | "queued" | "failed" | "blocked";
  reason: string;
  /** Echoed for the UI to render the outbound row. */
  message: TextMessage;
  timestamp: string;
}

// ---------- Health / smartwatch ---------------------------------------
//
// Generic health-metrics surface (no device-specific assumptions).
// All values are read-only and treated as sensitive: the summary
// avoids leaking precise values until the user opens the detail
// panel. There are no medical claims — metrics + trends only.

export type HealthProviderId =
  | "mock"
  | "apple-health"
  | "google-fit"
  | "fitbit"
  | "garmin"
  | "oura"
  | "none";

export type HealthPermissionId =
  | "heart-rate.read"
  | "sleep.read"
  | "activity.read"
  | "workouts.read"
  | "body.read";

export interface HealthPermissionState {
  id: HealthPermissionId;
  label: string;
  granted: boolean;
  reason: string;
}

export interface HealthProviderStatus {
  provider: HealthProviderId;
  displayName: string;
  connected: boolean;
  lastSyncAt: string | null;
  permissions: HealthPermissionState[];
  note: string;
}

export interface HeartRateMetric {
  current: number | null;
  restingBpm: number | null;
  averageBpm: number | null;
  /** HRV (RMSSD ms) when supported. */
  hrvMs: number | null;
  asOf: string | null;
}

export type SleepStage = "awake" | "light" | "deep" | "rem";

export interface SleepStageBreakdown {
  stage: SleepStage;
  minutes: number;
}

export interface SleepSummary {
  totalMinutes: number;
  /** 0-100 quality / readiness score when supported. */
  qualityScore: number | null;
  stages: SleepStageBreakdown[];
  startedAt: string | null;
  endedAt: string | null;
}

export interface ActivitySummary {
  steps: number;
  /** Active energy burned, kcal. */
  activeKcal: number | null;
  /** Distance walked/run, meters. */
  distanceMeters: number | null;
  activeMinutes: number | null;
  asOf: string | null;
}

export interface WorkoutSummary {
  id: string;
  kind: string;
  startedAt: string;
  durationMinutes: number;
  activeKcal: number | null;
  averageBpm: number | null;
  distanceMeters: number | null;
}

export interface HealthSummary {
  heart: HeartRateMetric | null;
  sleep: SleepSummary | null;
  activity: ActivitySummary | null;
  /** Optional non-medical headline. */
  highlight: string | null;
}

export interface HealthSummaryResponse {
  status: HealthProviderStatus;
  summary: HealthSummary | null;
  timestamp: string;
}

export interface HealthSleepResponse {
  status: HealthProviderStatus;
  sleep: SleepSummary | null;
  /** Trailing-week summaries (most-recent first). */
  history: SleepSummary[];
  timestamp: string;
}

export interface HealthHeartRateResponse {
  status: HealthProviderStatus;
  metric: HeartRateMetric | null;
  /** Recent samples for sparkline rendering. */
  samples: Array<{ at: string; bpm: number }>;
  timestamp: string;
}

export interface HealthActivityResponse {
  status: HealthProviderStatus;
  activity: ActivitySummary | null;
  daily: Array<{ date: string; steps: number; activeKcal: number | null }>;
  timestamp: string;
}

export interface HealthWorkoutsResponse {
  status: HealthProviderStatus;
  workouts: WorkoutSummary[];
  timestamp: string;
}

// ---------- Social media ----------------------------------------------
//
// Read + draft + publish for Instagram, X, and YouTube via their
// official APIs. Publishing is split from drafting: a draft is
// authored locally; a UI-driven publish click invokes the provider.
// No scraping, no automated logins, no private-message access via
// unsupported channels.

export type SocialPlatform = "instagram" | "x" | "youtube";

export interface SocialCapabilityFlags {
  canReadPosts: boolean;
  canReadMessages: boolean;
  canCreateDraft: boolean;
  canPublishText: boolean;
  canPublishImage: boolean;
  canPublishVideo: boolean;
  /** True until the operator completes the per-platform handshake. */
  requiresManualAuth: boolean;
  isConnected: boolean;
}

export interface SocialAccount {
  platform: SocialPlatform;
  handle: string;
  displayName: string | null;
  profileUrl: string | null;
  followers: number | null;
  following: number | null;
  postCount: number | null;
  capabilities: SocialCapabilityFlags;
  asOf: string;
}

export interface SocialMediaAsset {
  kind: "image" | "video";
  url: string;
  altText: string | null;
}

export interface SocialPost {
  id: string;
  platform: SocialPlatform;
  authorHandle: string;
  bodyPreview: string;
  truncated: boolean;
  media: SocialMediaAsset[];
  likes: number | null;
  comments: number | null;
  shares: number | null;
  postedAt: string;
  url: string;
}

export interface SocialMessage {
  id: string;
  platform: SocialPlatform;
  fromHandle: string;
  bodyPreview: string;
  truncated: boolean;
  receivedAt: string;
  read: boolean | null;
}

export interface SocialDraft {
  id: string;
  platform: SocialPlatform;
  body: string;
  assetUrls: string[];
  createdAt: string;
  updatedAt: string;
  published: boolean;
  publishedPostId: string | null;
}

export interface SocialProviderStatus {
  platform: SocialPlatform;
  displayName: string;
  capabilities: SocialCapabilityFlags;
  note: string;
  account: SocialAccount | null;
  lastSyncAt: string | null;
}

export interface SocialSummary {
  platform: SocialPlatform;
  handle: string | null;
  /** Top callout — newest post or message. */
  highlight: string | null;
  followers: number | null;
  unreadMessages: number | null;
  isConnected: boolean;
}

export interface SocialSummaryResponse {
  summaries: SocialSummary[];
  /** Per-platform full status (for the detail header). */
  statuses: SocialProviderStatus[];
  timestamp: string;
}

export interface SocialAccountsResponse {
  accounts: SocialAccount[];
  timestamp: string;
}

export interface SocialFeedResponse {
  posts: SocialPost[];
  timestamp: string;
}

export interface SocialMessagesResponse {
  messages: SocialMessage[];
  timestamp: string;
}

export interface CreateSocialDraftRequest {
  platform: SocialPlatform;
  body: string;
  assetUrls?: string[];
}

export interface CreateSocialDraftResponse {
  draft: SocialDraft;
  auditId: string;
  timestamp: string;
}

export interface SocialDraftsResponse {
  drafts: SocialDraft[];
  timestamp: string;
}

export interface PublishRequest {
  draftId: string;
}

export interface PublishResult {
  draft: SocialDraft;
  providerPostId: string | null;
  state: "published" | "queued" | "failed" | "blocked";
  reason: string;
  auditId: string;
  timestamp: string;
}

export interface SocialProviderStatusResponse {
  statuses: SocialProviderStatus[];
  timestamp: string;
}

// ---------- Memory & persistent context (ADR-0021) ---------------------

/** Stable kinds for durable memory records. */
export type MemoryRecordKind =
  | "fact"
  | "preference"
  | "correction"
  | "instruction"
  | "theme"
  | "project"
  | "relationship"
  | "note";

/** Origin of a durable memory record. */
export type MemoryRecordSource =
  | "user"
  | "inferred"
  | "system"
  | "drive"
  | "diary"
  | "gmail";

export interface MemoryRecord {
  id: string;
  kind: MemoryRecordKind;
  /** Optional canonical slug for dedupe; null for free-form notes. */
  key: string | null;
  content: string;
  source: MemoryRecordSource;
  /** Back-pointer into a conversation message when extracted from chat. */
  sourceMessageId: string | null;
  sourceLabel: string;
  /** 0..100. Higher records win when retrieval truncates. */
  salience: number;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export type ConversationMessageRole = "user" | "assistant" | "system" | "event";

export interface ConversationMessage {
  id: string;
  sessionId: string;
  role: ConversationMessageRole;
  content: string;
  surface: string;
  importance: number;
  tags: string[];
  extractedMemoryIds: string[];
  createdAt: string;
}

export interface ConversationSession {
  id: string;
  surface: string;
  startedAt: string;
  lastMessageAt: string;
  messageCount: number;
  summary: string;
  summaryUpdatedAt: string | null;
}

/**
 * POST /api/chat — now carries an optional sessionId so the backend
 * threads each message into the persistent conversation log. When
 * sessionId is omitted, the server starts a new session and returns
 * its id in the response (the frontend should latch it in
 * localStorage so refreshes stay in the same conversation).
 *
 * The session id is intentionally chosen by the frontend (it knows
 * when a user dismisses or rotates conversation context) — the
 * backend just persists what arrives.
 */
export interface ChatSessionExtension {
  /** Optional client-stable conversation id (UUIDv4 recommended). */
  sessionId?: string;
  /** Optional source surface (defaults to "chat"). */
  surface?: string;
}

export interface ChatResponseSessionExtension {
  /** Echoed back so the frontend can latch a freshly-minted session. */
  sessionId: string;
  /** Per-message ids the backend just persisted. */
  userMessageId: string;
  assistantMessageId: string;
}

/** Source-specific memory summary (Drive truth folder, diary, etc.). */
export interface MemorySourceSummary {
  id: string;
  kind: string;
  externalId: string;
  externalRevision: string | null;
  externalModifiedAt: string | null;
  label: string;
  summary: string;
  byteSize: number;
  processedAt: string;
  error: string | null;
}

export type ContextSourceReadyState =
  | "ready"
  | "loading"
  | "partial"
  | "not-configured"
  | "not-connected"
  | "scope-missing"
  | "empty"
  | "error";

export interface ContextSourceReadiness {
  id: "gmail" | "drive" | "diary" | "calendar" | string;
  label: string;
  state: ContextSourceReadyState;
  indexedRecords: number;
  indexedSources: number;
  lastIndexedAt: string | null;
  reason: string;
}

/**
 * GET /api/context/startup — the bootstrap context bundle Waz uses
 * to feel like a continuing relationship instead of a fresh chatbot.
 * Every field is best-effort: an integration that is not configured
 * surfaces as an empty list / null, never an error. The frontend
 * displays a single "Loading your context…" state while this is
 * in flight; the response is also pulled into the chat system
 * prompt on the next /api/chat call.
 */
export interface StartupContextResponse {
  generatedAt: string;
  /** Identity record (display name, primary email) for personalisation. */
  identity: {
    displayName: string | null;
    primaryEmail: string | null;
  };
  /** Durable memory records ranked by salience + recency. */
  durableMemory: MemoryRecord[];
  /** Compact rolling summaries of the N most-recent conversation sessions. */
  recentConversations: Array<{
    session: ConversationSession;
    excerpt: ConversationMessage[];
  }>;
  /** Currently-open threads inferred from durable-memory `project`/`theme` rows. */
  openThreads: Array<{ key: string | null; content: string; updatedAt: string }>;
  /** Drive truth/diary summaries that survived the last sync. */
  driveTruth: MemorySourceSummary[];
  /** Last-known widget summaries (jobs, banking, calendar, etc.). */
  widgetSnapshots: Array<{ key: string; payload: unknown; capturedAt: string }>;
  /** Per-source boot/readiness state for personal context ingestion. */
  sourceReadiness: ContextSourceReadiness[];
  /** Free-form per-source loading notes shown in the UI. */
  notes: string[];
}

export interface ContextReadinessResponse {
  generatedAt: string;
  sources: ContextSourceReadiness[];
}

export interface PersonalContextSyncResponse {
  generatedAt: string;
  sources: ContextSourceReadiness[];
  recordsTouched: number;
}

/** GET /api/memory — flat list of durable-memory records. */
export interface MemoryListResponse {
  records: MemoryRecord[];
  total: number;
  timestamp: string;
}

/** PUT /api/memory — upsert a durable memory record. */
export interface MemoryUpsertRequest {
  id?: string;
  kind: MemoryRecordKind;
  key?: string | null;
  content: string;
  source?: MemoryRecordSource;
  sourceLabel?: string;
  salience?: number;
  expiresAt?: string | null;
}

export interface MemoryUpsertResponse {
  record: MemoryRecord;
  auditId: string;
}

/** DELETE /api/memory/:id — revoke a durable memory record. */
export interface MemoryDeleteResponse {
  id: string;
  deleted: boolean;
  auditId: string;
  timestamp: string;
}

/** GET /api/conversations — list of recent sessions for inspection. */
export interface ConversationListResponse {
  sessions: ConversationSession[];
  timestamp: string;
}

/** GET /api/conversations/:id — full message log for a session. */
export interface ConversationDetailResponse {
  session: ConversationSession;
  messages: ConversationMessage[];
  timestamp: string;
}

/**
 * POST /api/memory/sync-drive — kick off a Drive truth/diary sync.
 * Body is empty (the configured folder ids are read server-side).
 */
export interface DriveTruthSyncResponse {
  /**
   * Per-folder summary of what changed since the last successful
   * sync: which files were reprocessed, which were skipped due to
   * matching change-detection metadata, and which errored.
   */
  folders: Array<{
    kind: "truth-objective" | "truth-subjective" | "diary" | string;
    folderId: string;
    state:
      | "not-configured"
      | "not-connected"
      | "ok"
      | "partial"
      | "error";
    reason: string;
    processed: number;
    skipped: number;
    errors: number;
  }>;
  generatedAt: string;
  /** Total durable-memory records refreshed by this sync. */
  recordsTouched: number;
}

// ---------- Application sign-in / session (ADR-0022) -------------------
//
// Waz is single-user. Sign-in is Google OAuth, restricted to a single
// allowlisted email (`wasif.k1112@gmail.com` in production). No
// usernames, no passwords, no anonymous mode. See ADR-0022.

export interface AuthSessionResponse {
  /** True iff the request carried a valid, unexpired session cookie. */
  authenticated: boolean;
  /** Signed-in Google email (lowercase). Only present when authenticated. */
  email: string | null;
  /** Display name from the Google id_token, when available. */
  name: string | null;
  /** Session expiry in seconds since epoch. Null when unauthenticated. */
  expiresAt: number | null;
  /**
   * True iff this deployment is running in production. The login page
   * uses this to refuse to render a dev-bypass affordance even if one
   * existed in the SPA bundle.
   */
  production: boolean;
  /**
   * True iff the server has a fully configured login OAuth client
   * (client id + secret + allowed email + session secret). When false,
   * the login page surfaces a "deployment not configured" message
   * instead of pretending Google sign-in works.
   */
  loginConfigured: boolean;
}

export interface AuthLoginUrlResponse {
  /** Google consent URL to redirect the browser to. */
  url: string;
  /** State nonce, also stored as a single-use HttpOnly cookie. */
  state: string;
  /** State TTL in seconds. */
  expiresInSeconds: number;
}

export interface AuthLogoutResponse {
  ok: true;
}

// ---------- Semantic memory retrieval (ADR-0023) -----------------------

/**
 * POST /api/memory/embed-backfill — one-shot pass that embeds every
 * `memory_records` row that lacks an embedding row (or whose
 * embedding row is stamped with a different model than the current
 * configured one). Returns counts only; never the vectors.
 */
export interface MemoryEmbedBackfillResponse {
  /** Records whose embedding was missing AND was generated by this pass. */
  embedded: number;
  /** Records skipped because the configured embedding model is disabled. */
  skipped: number;
  /** Records that errored mid-pass. */
  errors: number;
  /** Records inspected total. */
  total: number;
  /** Embedding model the pass used. */
  model: string;
  /** Vector dimension the pass produced. */
  dim: number;
  generatedAt: string;
}

// ---------- Scheduled memory tasks (ADR-0024) -------------------------

/**
 * POST /api/memory/rollup — kick off an episodic-to-durable rollup
 * pass. Heuristic: phrases that recur across distinct chat
 * sessions get promoted into `theme` durable-memory records.
 */
export interface MemoryRollupResponse {
  /** Distinct candidate phrases observed in the window. */
  candidates: number;
  /** Candidates promoted into a durable theme record. */
  promoted: number;
  /** Candidates whose theme record already existed (idempotent upsert). */
  refreshed: number;
  /** Windows-scanned message count. */
  messageWindow: number;
  generatedAt: string;
}

/**
 * POST /api/memory/sessions/:id/summarize — refresh the rolling
 * summary for a single conversation session.
 */
export interface MemorySessionSummarizeResponse {
  sessionId: string;
  summary: string;
  summaryUpdatedAt: string;
  /** Whether the LLM was used (false ⇒ trivial fallback summary). */
  usedLlm: boolean;
}
