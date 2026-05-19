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
  /** Plain-text body. HTML stays out of scope per ADR-0006; attachments are widened by ADR-0030 below. */
  text: string;
  /**
   * Optional reply context. When present, the outgoing send attaches
   * to the existing Gmail thread and adds In-Reply-To / References
   * headers. Plain-text + single-recipient constraints from ADR-0006
   * still apply.
   */
  replyTo?: GmailReplyContext;
  /**
   * ADR-0030 — attachment handle ids previously returned by
   * `POST /api/google/gmail/attachment/upload`. Max 10. Each handle
   * must belong to the current session and must not be expired.
   * Out of scope per ADR-0006 §7: HTML body, CC, BCC, multi-recipient.
   */
  attachments?: string[];
}

// ---- Gmail attachments (ADR-0030) -----------------------------------

/**
 * Return shape of the `POST /api/google/gmail/attachment/upload`
 * endpoint. The handle is opaque per-session and scoped to the
 * single user; it never leaves the backend except as this id.
 */
export interface GmailAttachmentHandle {
  /** Opaque per-session id; surfaced verbatim to /prepare-send. */
  handleId: string;
  /** Client-supplied filename, NFC-normalized and sanitized. */
  filename: string;
  /** Canonicalized; must be on the ADR-0030 §2 allowlist. */
  contentType: string;
  /** Bytes, post-decode. */
  size: number;
  /** Hex digest of the raw bytes. */
  sha256: string;
  /** ISO timestamp the upload completed. */
  uploadedAt: string;
  /** ISO timestamp the handle hard-expires at (ADR-0030 §4). */
  expiresAt: string;
}

/**
 * Metadata-only preview entry surfaced on prepare envelopes (send
 * and draft-create) and the approval card. Preview entries MUST
 * NOT carry a `bytes`, `base64`, `dataUrl`, or any other content-
 * bearing field — the byte content lives in the upload-store map
 * only and the approval surface never sees raw bytes (ADR-0030
 * §3.2 / §3.3).
 */
export interface GmailAttachmentPreviewEntry {
  filename: string;
  contentType: string;
  size: number;
  /** First 12 hex chars of sha256, for the approval card. */
  sha256Prefix: string;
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
  /**
   * ADR-0030 — metadata-only preview entries for every attachment
   * the send carries. Empty array when no attachments are attached.
   */
  attachments: GmailAttachmentPreviewEntry[];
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
  /**
   * ADR-0030 — attachment handle ids previously returned by
   * `POST /api/google/gmail/attachment/upload`. Same shape and
   * constraints as `GmailPrepareSendRequest.attachments`.
   */
  attachments?: string[];
}

export interface GmailDraftPreparePayload {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
  /**
   * ADR-0030 — metadata-only preview entries for every attachment
   * the draft will carry. Empty array when no attachments are bound.
   */
  attachments: GmailAttachmentPreviewEntry[];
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
  /** True iff this attendee is Labeeb. */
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
  /** True iff the event has attendees other than Labeeb. */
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
  /** True iff the event has attendees other than Labeeb. Attendees themselves never returned. */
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
// The list endpoints return minimised snippets. When Labeeb selects an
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
  /** Detected as organizer for Labeeb; null when not inferable. */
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
   * Optional steering hint from Labeeb. Free-form text. Capped server-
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

