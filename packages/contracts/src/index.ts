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

// ---------- Chat (foundation-test, ADR-0003) --------------------------

export interface ChatRequest {
  prompt: string;
  /** Optional override; defaults to the backend's configured model. */
  model?: string;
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
  /** Provider-declared custom questions if exposed (Greenhouse only today). */
  customQuestions: JobCustomQuestion[];
  /** True iff the provider's API exposed an `apply_url` for hand-off. */
  hasApplyUrl: boolean;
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
  /** Approval granted; submission stub recorded but no real send. */
  | "submission-deferred"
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
   * Explicit acknowledgement that this is a stub. Must be true; the
   * backend never performs a real third-party submission in this slice
   * regardless of value.
   */
  acknowledgeStub: true;
  /**
   * Optional approval id if one already exists for this package.
   * When absent, the backend issues a fresh approval and returns 409
   * `approval_required` with the new id.
   */
  approvalId?: string;
}

export interface ApplicationSubmissionResponse {
  package: ApplicationPackage;
  /**
   * Always false in this slice. Future ADRs may flip this for
   * specifically-authorized provider+account pairings.
   */
  submitted: false;
  /** Audit-entry id for the submission attempt. */
  auditId: string;
  /** Why submission was not performed. */
  reason: string;
}

export interface ApplicationsListResponse {
  packages: ApplicationPackage[];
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

export interface BankingTransactionsResponse {
  transactions: BankTransaction[];
  /** Days of history covered. */
  windowDays: number;
  health: BankingHealth;
  timestamp: string;
}
