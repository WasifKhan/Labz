import type {
  CalendarEventDetail,
  CalendarEventDetailResponse,
  CalendarSnippetsResponse,
  DriveFileDetail,
  DriveFileDetailResponse,
  DriveFilePreview,
  DriveFilePreviewKind,
  DriveFilePreviewResponse,
  DriveSnippetsResponse,
  GmailMessageDetailResponse,
  GmailSnippetsResponse,
  GoogleAuthUrlResponse,
  GoogleDisconnectResponse,
  GoogleIdentity,
  GoogleStatusResponse,
} from "@labz/contracts";

import type { AppConfig } from "../../config.js";
import { ServiceUnavailableError, UpstreamError, ValidationError } from "../../errors.js";
import {
  GOOGLE_REQUESTED_SCOPES,
  GOOGLE_SCOPE_CALENDAR,
  GOOGLE_SCOPE_CONTACTS,
  GOOGLE_SCOPE_CONTACTS_READONLY,
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_DOCUMENTS,
  GOOGLE_SCOPE_DRIVE,
  GOOGLE_SCOPE_GMAIL_MODIFY,
  GoogleOAuthClient,
  OAuthScopeWidenedError,
  OAuthUpstreamError,
  CalendarClient,
  ContactsClient,
  DocsClient,
  DriveClient,
  FileTokenStore,
  GmailClient,
  hasCalendarReadAccess,
  hasContactsWriteAccess,
  hasDocsWriteAccess,
  hasDriveReadAccess,
  hasGmailReadAccess,
  hasGmailSendAccess,
  hasGmailWriteAccess,
  hasCalendarWriteAccess,
  hasDriveWriteAccess,
  hasScope,
  type StoredTokens,
  type TokenStore,
} from "../../providers/google/index.js";
import { isContentStreamSupported } from "../../providers/google/surfaces.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import type { AttachmentStageService } from "../google-mutations/attachment-stage.js";
import { GoogleMutationsService } from "../google-mutations/index.js";
import { authorize } from "../permissions.js";

/**
 * Google integration service — foundation slice (ADR-0004).
 *
 * Read-only. The service:
 *   1. Risk-classifies each call via `permissions.authorize`.
 *   2. Loads tokens via the connector seam.
 *   3. Returns minimised snippet shapes to the route layer.
 *   4. Appends an audit-log entry with scope used + result count
 *      (never raw payloads).
 *
 * Failure modes are degraded, not loud:
 *   - Missing OAuth client → `service_unavailable` on connect/callback;
 *     `disconnected` payloads on the snippet endpoints (with a clear
 *     reason in `state.notes`).
 *   - Missing tokens → `disconnected` payloads, never a 5xx.
 *   - Upstream revocation → tokens are cleared, audit entry written,
 *     subsequent snippet calls return `disconnected`.
 */
export class GoogleIdentityService {
  // NOTE: members below are widened from `protected` → `public` so that the
  // submodule free-functions (see google/drive-read/_list-metadata.ts,
  // _content-preview.ts) can read them through the typed `Context = this`
  // shape used by the shell-class + free-function-body pattern. Visibility-
  // only widening; no behavior change. Subclass chain (gmail-read →
  // calendar-read → drive-read) is preserved byte-for-byte.
  readonly tokenStore: TokenStore;
  readonly oauth: GoogleOAuthClient | null;
  readonly gmail = new GmailClient();
  readonly calendar = new CalendarClient();
  readonly drive = new DriveClient();
  readonly docs = new DocsClient();
  readonly contacts = new ContactsClient();
  bootstrapped = false;
  /** Cached identity for the current connection; null until first read. */
  cachedIdentity: GoogleIdentity | null = null;
  /**
   * Unified Gmail send / mutation surface. Per the 2026-05-17 fold of
   * `services/gmail-send.ts` into `services/google-mutations/`,
   * `gmailSend` and `mutations` reference the same instance — the
   * canonical surface. Routes that call `gmailSend.suggestRecipients`,
   * `gmailSend.prepareSend`, or `gmailSend.send` continue to resolve
   * unchanged; the methods now live on `GoogleGmailSendMutationService`
   * (the immediate parent of `GoogleMutationsService`).
   */
  readonly gmailSend: GoogleMutationsService;
  readonly mutations: GoogleMutationsService;
  /** ADR-0030 — attachment staging service, exposed for the upload route. */
  readonly attachmentStage: AttachmentStageService | null;

  constructor(
    readonly config: AppConfig,
    readonly audit: AuditLog,
    approvals: ApprovalsService,
    overrides: {
      tokenStore?: TokenStore;
      oauth?: GoogleOAuthClient | null;
      attachmentStage?: AttachmentStageService | null;
    } = {},
  ) {
    this.tokenStore = overrides.tokenStore ?? new FileTokenStore(config.google.tokenPath);
    if (overrides.oauth !== undefined) {
      this.oauth = overrides.oauth;
    } else if (config.google.clientId && config.google.clientSecret) {
      this.oauth = new GoogleOAuthClient(
        {
          clientId: config.google.clientId,
          clientSecret: config.google.clientSecret,
          redirectUri: config.google.redirectUri,
        },
        this.tokenStore,
      );
    } else {
      this.oauth = null;
    }
    const attachmentStage = overrides.attachmentStage ?? null;
    this.attachmentStage = attachmentStage;
    this.mutations = new GoogleMutationsService({
      oauth: this.oauth,
      tokenStore: this.tokenStore,
      gmail: this.gmail,
      calendar: this.calendar,
      drive: this.drive,
      docs: this.docs,
      contacts: this.contacts,
      approvals,
      audit,
      resolveSenderEmail: () => this.resolveSenderEmail(),
      attachmentStage,
      attachmentsLive: config.google.attachmentsLive,
    });
    // Single instance — the 2026-05-17 fold collapsed the legacy
    // `GmailSendService` into the canonical mutation surface. Both
    // names now resolve to the same `GoogleMutationsService`.
    this.gmailSend = this.mutations;
  }

  /**
   * Resolve the connected account's primary email address. Used by
   * the send service to pin From; never read from request input.
   */
  async resolveSenderEmail(): Promise<string | null> {
    if (this.cachedIdentity?.email) return this.cachedIdentity.email;
    if (!this.oauth) return null;
    try {
      const tokens = await this.oauth.getAccessToken();
      if (!tokens) return null;
      this.cachedIdentity = await this.ensureAllowedIdentity(
        tokens.accessToken,
        "google.identity.read",
      );
      return this.cachedIdentity?.email ?? null;
    } catch {
      return null;
    }
  }

  isConfigured(): boolean {
    return this.oauth !== null;
  }

  getOAuthClient(): GoogleOAuthClient | null {
    return this.oauth;
  }

  getGmailClient(): GmailClient {
    return this.gmail;
  }

  /**
   * Best-effort: enumerate up to `limit` Drive files whose name
   * contains `hint` (case-insensitive) and look like resumes (PDF
   * or .docx). Returns an empty array when Drive is not connected
   * or the metadata scope is missing. Never throws on auth errors.
   */
  allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "labeeb" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new ValidationError(`Action "${actionClass}" not allowed at low-risk tier.`);
    }
  }

  surfaceDescriptors(grantedScopes: string[]): GoogleStatusResponse["surfaces"] {
    return [
      {
        id: "identity",
        enabled: grantedScopes.some((s) => s === "openid" || s === "email"),
        note: "Read connected account email + display name.",
      },
      {
        id: "gmail",
        enabled: hasGmailReadAccess(grantedScopes),
        note:
          "Recent inbox snippets. ADR-0009 §1 authorizes `gmail.modify` which " +
          "subsumes readonly and send.",
      },
      {
        id: "gmail-send",
        enabled: hasGmailSendAccess(grantedScopes),
        note:
          "Per-action approval-gated plain-text send from the connected account " +
          "(ADR-0006; coexists under `gmail.modify` per ADR-0009 §2).",
      },
      {
        id: "calendar",
        enabled: hasCalendarReadAccess(grantedScopes),
        note:
          hasCalendarWriteAccess(grantedScopes)
            ? "Read + write on the primary calendar (ADR-0009 §1)."
            : "Read-only upcoming events on the primary calendar.",
      },
      {
        id: "drive",
        enabled: hasDriveReadAccess(grantedScopes),
        note:
          hasDriveWriteAccess(grantedScopes)
            ? "Read + write on My Drive files; permission edits gate behind fresh approval (ADR-0009 §2)."
            : "Read-only recent file metadata.",
      },
      {
        id: "docs",
        enabled:
          hasScope(grantedScopes, GOOGLE_SCOPE_DOCUMENTS) ||
          hasScope(grantedScopes, GOOGLE_SCOPE_DOCS_READONLY),
        note: hasDocsWriteAccess(grantedScopes)
          ? "Read + batchUpdate on Docs (ADR-0009 §2)."
          : "Scope reserved; doc edit surface not enabled.",
      },
      {
        id: "contacts",
        enabled:
          hasScope(grantedScopes, GOOGLE_SCOPE_CONTACTS) ||
          hasScope(grantedScopes, GOOGLE_SCOPE_CONTACTS_READONLY),
        note: hasContactsWriteAccess(grantedScopes)
          ? "Read + write on Contacts (ADR-0009 §2)."
          : "Scope reserved; contact edits not enabled.",
      },
      {
        id: "maps",
        enabled: false,
        note:
          "Not authorized. Maps / location are tracked as a future integration " +
          "(docs/integrations/google.md §10) and require a separate ADR.",
      },
    ];
  }

  expectedGoogleEmail(): string | null {
    const configured = this.config.auth?.allowedEmail?.trim().toLowerCase() ?? null;
    if (configured) return configured;
    // Many older unit tests construct AppConfig by hand without the
    // ADR-0022 auth block. Real dev/prod config always supplies
    // LABZ_ALLOWED_EMAIL; keep the hard default there, but avoid
    // rewriting unrelated fixture suites.
    if (this.config.nodeEnv === "test") return null;
    return "labeeb.k1112@gmail.com";
  }

  async ensureAllowedIdentity(
    accessToken: string,
    originActionClass: string,
  ): Promise<GoogleIdentity> {
    const expected = this.expectedGoogleEmail();
    if (!expected) {
      if (this.cachedIdentity) return this.cachedIdentity;
      try {
        const identity = await this.oauth!.fetchIdentity(accessToken);
        this.cachedIdentity = identity;
        return identity;
      } catch {
        return { email: "", displayName: null };
      }
    }
    if (
      this.cachedIdentity?.email &&
      this.cachedIdentity.email.trim().toLowerCase() === expected
    ) {
      return this.cachedIdentity;
    }
    const identity = await this.oauth!.fetchIdentity(accessToken);
    const actual = identity.email.trim().toLowerCase();
    if (actual !== expected) {
      await this.tokenStore.clear();
      this.cachedIdentity = null;
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.revoked-local",
        riskClass: "low",
        reversibility: "irreversible",
        target: "google:tokens",
        outcome: "denied",
        detail: {
          reason: "account_mismatch",
          origin: originActionClass,
          expectedEmail: expected,
          connectedEmail: actual,
        },
      });
      throw new GoogleAccountMismatchError(actual, expected);
    }
    return identity;
  }

  async getAllowedAccessToken(
    actionClass: string,
  ): Promise<
    | { state: "ok"; tokens: StoredTokens }
    | { state: "not-configured" | "not-connected"; reason: string }
  > {
    if (!this.oauth) {
      return { state: "not-configured", reason: "Google OAuth not configured." };
    }
    try {
      const tokens = await this.oauth.getAccessToken();
      if (!tokens) {
        return { state: "not-connected", reason: "Google is not connected." };
      }
      await this.ensureAllowedIdentity(tokens.accessToken, actionClass);
      return { state: "ok", tokens };
    } catch (err) {
      const handled = await this.handleAuthFailure(actionClass, err);
      if (handled.disconnected) {
        return { state: "not-connected", reason: handled.reason };
      }
      throw err;
    }
  }

  async runSnippet<T>(opts: {
    actionClass:
      | "google.gmail.snippet.read"
      | "google.calendar.snippet.read"
      | "google.drive.snippet.read";
    /** Scope name used in audit-log detail. */
    scope: string;
    /** Whether the granted scopes are sufficient for this surface. */
    scopeCheck: (grantedScopes: string[]) => boolean;
    target: string;
    queryShape: Record<string, unknown>;
    fetch: (accessToken: string) => Promise<{ items: T[]; partialFailures?: number }>;
  }): Promise<GoogleSnippetEnvelopeT<T>> {
    this.allow(opts.actionClass);
    await (this as unknown as { ensureBootstrapped(): Promise<void> }).ensureBootstrapped();
    const timestamp = new Date().toISOString();

    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken(opts.actionClass);
    if (access.state !== "ok") {
      return {
        state: "disconnected",
        reason:
          access.state === "not-connected"
            ? access.reason
            : "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!opts.scopeCheck(scopes)) {
      return {
        state: "disconnected",
        reason:
          `The stored token does not include the required scope (${opts.scope}). ` +
          "Re-run the consent flow.",
        timestamp,
      };
    }

    try {
      const { items, partialFailures } = await opts.fetch(tokens.accessToken);
      const entry = this.audit.append({
        actor: `backend.services.google.${actorSurface(opts.actionClass)}`,
        actionClass: opts.actionClass,
        riskClass: "low",
        reversibility: "reversible",
        target: opts.target,
        outcome: "success",
        detail: {
          scope: opts.scope,
          queryShape: opts.queryShape,
          resultCount: items.length,
          partialFailures: partialFailures ?? 0,
        },
      });
      return {
        state: "connected",
        items,
        fetchedAt: entry.timestamp,
        scope: opts.scope,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure(opts.actionClass, err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: `backend.services.google.${actorSurface(opts.actionClass)}`,
        actionClass: opts.actionClass,
        riskClass: "low",
        reversibility: "reversible",
        target: opts.target,
        outcome: "failure",
        detail: {
          scope: opts.scope,
          queryShape: opts.queryShape,
          error: errorSummary(err),
        },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
  }

  /**
   * Decide whether an OAuth/upstream error means we are now
   * disconnected (token revoked / scope widened) or whether it's a
   * transient upstream issue to bubble up.
   */
  async handleAuthFailure(
    actionClass: string,
    err: unknown,
  ): Promise<{ disconnected: boolean; reason: string }> {
    if (err instanceof GoogleAccountMismatchError) {
      return {
        disconnected: true,
        reason:
          `Connected Google account ${err.actualEmail} is not allowed. ` +
          `Labz only accepts ${err.expectedEmail}; re-run consent with that account.`,
      };
    }
    if (err instanceof OAuthScopeWidenedError) {
      await this.tokenStore.clear();
      this.cachedIdentity = null;
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.revoked-local",
        riskClass: "low",
        reversibility: "irreversible",
        target: "google:tokens",
        outcome: "denied",
        detail: { reason: "scope_widened", origin: actionClass, forbidden: err.forbidden },
      });
      return {
        disconnected: true,
        reason: "Stored token had forbidden scopes; local tokens cleared.",
      };
    }
    if (err instanceof OAuthUpstreamError && (err.status === 400 || err.status === 401)) {
      const code = (err.code ?? "").toLowerCase();
      if (
        err.status === 400 &&
        (code === "invalid_grant" || code === "unauthorized_client")
      ) {
        await this.tokenStore.clear();
        this.cachedIdentity = null;
        this.audit.append({
          actor: "backend.services.google.oauth",
          actionClass: "google.oauth.revoked-upstream",
          riskClass: "low",
          reversibility: "irreversible",
          target: "google:tokens",
          outcome: "denied",
          detail: { reason: "invalid_grant", origin: actionClass },
        });
        return {
          disconnected: true,
          reason:
            "Google reported the stored token is no longer valid. Re-run the consent flow.",
        };
      }
      if (err.status === 401) {
        await this.tokenStore.clear();
        this.cachedIdentity = null;
        this.audit.append({
          actor: "backend.services.google.oauth",
          actionClass: "google.oauth.revoked-upstream",
          riskClass: "low",
          reversibility: "irreversible",
          target: "google:tokens",
          outcome: "denied",
          detail: { reason: "unauthorized", origin: actionClass },
        });
        return { disconnected: true, reason: "Google rejected the stored token." };
      }
    }
    return { disconnected: false, reason: "" };
  }
}

export class GoogleAccountMismatchError extends Error {
  constructor(
    readonly actualEmail: string,
    readonly expectedEmail: string,
  ) {
    super(
      `Connected Google account ${actualEmail} is not allowed; expected ${expectedEmail}.`,
    );
    this.name = "GoogleAccountMismatchError";
  }
}

export type GoogleSnippetEnvelopeT<T> =
  | {
      state: "connected";
      items: T[];
      fetchedAt: string;
      scope: string;
      auditId: string;
    }
  | { state: "disconnected"; reason: string; timestamp: string };

export function actorSurface(actionClass: string): "gmail" | "calendar" | "drive" {
  if (actionClass.startsWith("google.gmail.")) return "gmail";
  if (actionClass.startsWith("google.calendar.")) return "calendar";
  return "drive";
}

/**
 * Hard size cap on Drive previews. 64 KB is large enough to render a
 * typical README / Google Doc and small enough to keep the response
 * snappy. Anything larger is reported as `truncated: true`.
 */
export const DRIVE_PREVIEW_CAP_BYTES = 64 * 1024;

/**
 * ADR-0012: hard refusal cap for inline image / PDF previews. 25 MB is
 * large enough for typical phone photos and most working PDFs and
 * small enough that a single request can't tie up the worker. Files
 * above the cap are refused with a 413 envelope; the operator still
 * has the Drive `webViewLink` for full-fidelity viewing.
 */
export const DRIVE_CONTENT_CAP_BYTES = 25 * 1024 * 1024;

export function pickPreviewKind(mime: string): DriveFilePreviewKind {
  if (mime === "application/vnd.google-apps.document") return "google-doc";
  if (mime === "application/vnd.google-apps.spreadsheet") return "google-sheet-csv";
  if (mime === "application/vnd.google-apps.presentation") return "google-doc";
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/x-yaml" ||
    mime === "application/x-ndjson"
  ) {
    return "text";
  }
  return "unsupported";
}

export function toCalendarEventDetail(
  e: import("../../providers/google/index.js").CalendarEventResource,
): CalendarEventDetail {
  const start = e.start.dateTime ?? e.start.date ?? "";
  const end = e.end.dateTime ?? e.end.date ?? "";
  const allDay = Boolean(e.start.date && !e.start.dateTime);
  const attendees: CalendarEventDetail["attendees"] = (e.attendees ?? []).map((a) => {
    const apiAttendee = a as {
      email?: string;
      displayName?: string;
      self?: boolean;
      responseStatus?: string;
    };
    const status = apiAttendee.responseStatus ?? "needsAction";
    const normalised: CalendarEventDetail["attendees"][number]["responseStatus"] =
      status === "needsAction" ||
      status === "declined" ||
      status === "tentative" ||
      status === "accepted"
        ? status
        : "unknown";
    return {
      email: apiAttendee.email ?? "",
      displayName: apiAttendee.displayName ?? null,
      self: Boolean(apiAttendee.self),
      responseStatus: normalised,
    };
  });
  // Look for an obvious meeting link in description / location. Conservative —
  // surfaces it only when we can match a Meet / Zoom / Teams / generic https URL.
  const meetingLink = findMeetingLink(e.description ?? "", e.location ?? "");
  const organizerEmail = attendees.find((a) => a.self)?.email ?? null;
  return {
    id: e.id,
    summary: e.summary,
    description: e.description,
    location: e.location,
    start,
    end,
    allDay,
    htmlLink: e.htmlLink,
    status: e.status,
    attendees,
    meetingLink,
    organizerEmail,
  };
}

export function findMeetingLink(description: string, location: string): string | null {
  // Order matters: prefer the dedicated meeting providers over a generic URL.
  const haystack = `${location}\n${description}`;
  const patterns: RegExp[] = [
    /https:\/\/meet\.google\.com\/[a-zA-Z0-9-]+/,
    /https:\/\/[\w-]*zoom\.us\/(?:j|my|w)\/[\w?=&./-]+/,
    /https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[\w%./&?=-]+/,
    /https:\/\/teams\.live\.com\/[\w%./&?=-]+/,
    /https:\/\/[\w.-]+\/[\w%/.?=&-]*meet[\w%/.?=&-]*/i,
  ];
  for (const re of patterns) {
    const m = haystack.match(re);
    if (m) return m[0];
  }
  return null;
}

export function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}

export function humanReason(err: unknown): string {
  if (err instanceof GoogleAccountMismatchError) {
    return (
      `Connected Google account ${err.actualEmail} is not allowed. ` +
      `Labz only accepts ${err.expectedEmail}; re-run consent with that account.`
    );
  }
  if (err instanceof OAuthScopeWidenedError) {
    return "Google returned a token with forbidden scopes. Re-run consent without expanding scopes.";
  }
  if (err instanceof OAuthUpstreamError) {
    return `Google rejected the OAuth exchange (HTTP ${err.status}).`;
  }
  return "Google OAuth exchange failed.";
}
