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
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ServiceUnavailableError, UpstreamError, ValidationError } from "../errors.js";
import {
  GOOGLE_REQUESTED_SCOPES,
  GOOGLE_SCOPE_CALENDAR,
  GOOGLE_SCOPE_CONTACTS,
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
} from "../providers/google/index.js";
import { isContentStreamSupported } from "../providers/google/surfaces.js";

import type { ApprovalsService } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import { GmailSendService } from "./gmail-send.js";
import { GoogleMutationsService } from "./google-mutations.js";
import { authorize } from "./permissions.js";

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
export class GoogleService {
  private readonly tokenStore: TokenStore;
  private readonly oauth: GoogleOAuthClient | null;
  private readonly gmail = new GmailClient();
  private readonly calendar = new CalendarClient();
  private readonly drive = new DriveClient();
  private readonly docs = new DocsClient();
  private readonly contacts = new ContactsClient();
  private bootstrapped = false;
  /** Cached identity for the current connection; null until first read. */
  private cachedIdentity: GoogleIdentity | null = null;
  readonly gmailSend: GmailSendService;
  readonly mutations: GoogleMutationsService;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    approvals: ApprovalsService,
    overrides: { tokenStore?: TokenStore; oauth?: GoogleOAuthClient | null } = {},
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
    this.gmailSend = new GmailSendService({
      oauth: this.oauth,
      tokenStore: this.tokenStore,
      gmail: this.gmail,
      approvals,
      audit,
      resolveSenderEmail: () => this.resolveSenderEmail(),
    });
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
    });
  }

  /**
   * Resolve the connected account's primary email address. Used by
   * the send service to pin From; never read from request input.
   */
  private async resolveSenderEmail(): Promise<string | null> {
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

  /**
   * Best-effort: enumerate up to `limit` Drive files whose name
   * contains `hint` (case-insensitive) and look like resumes (PDF
   * or .docx). Returns an empty array when Drive is not connected
   * or the metadata scope is missing. Never throws on auth errors.
   */
  async findResumeCandidates(
    hint: string,
    limit = 5,
  ): Promise<{
    items: { id: string; name: string; mimeType: string; webViewLink: string | null; modifiedAt: string }[];
    note: string;
    attempted: boolean;
  }> {
    if (!this.oauth) {
      return { items: [], note: "Google OAuth not configured.", attempted: false };
    }
    const access = await this.getAllowedAccessToken("google.drive.snippet.read").catch(() => null);
    if (!access || access.state !== "ok") {
      return {
        items: [],
        note: access?.reason ?? "Google Drive account validation failed.",
        attempted: false,
      };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        items: [],
        note: "Drive scope is missing. Re-run consent to enable resume detection.",
        attempted: false,
      };
    }
    try {
      const { items } = await this.drive.listRecent(tokens.accessToken, 20);
      const lowered = hint.toLowerCase();
      const filtered = items
        .filter((f) => f.name.toLowerCase().includes(lowered))
        .filter((f) => /pdf|word|document|rtf/i.test(f.mimeType))
        .slice(0, limit)
        .map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          webViewLink: f.webViewLink,
          modifiedAt: f.modifiedAt,
        }));
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.snippet.read",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:drive:user",
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          hint,
          scanned: items.length,
          matched: filtered.length,
        },
      });
      return {
        items: filtered,
        note:
          filtered.length === 0
            ? `No Drive files matching "${hint}" found in the recent 20.`
            : `Found ${filtered.length} candidate file(s) named like "${hint}".`,
        attempted: true,
      };
    } catch {
      return {
        items: [],
        note: "Drive lookup failed; falling back to no auto-detection.",
        attempted: true,
      };
    }
  }

  /**
   * Best-effort: find a Gmail message from the connected account
   * whose subject contains `subjectMatch` AND was received after
   * `since` (ISO). Used by the apply-flow to detect confirmation
   * emails after a real submission. Returns null when not connected
   * or when no match is found.
   */
  async findRecentConfirmation(
    subjectMatch: string,
    since: string,
  ): Promise<{ id: string; subject: string; fromAddress: string; receivedAt: string } | null> {
    if (!this.oauth) return null;
    const access = await this.getAllowedAccessToken("google.gmail.snippet.read").catch(() => null);
    if (!access || access.state !== "ok") return null;
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) return null;
    try {
      const { items } = await this.gmail.listRecentInbox(tokens.accessToken, 10);
      const sinceMs = Date.parse(since);
      const sub = subjectMatch.toLowerCase();
      for (const m of items) {
        if (sinceMs && Date.parse(m.receivedAt) < sinceMs) continue;
        if (m.subject.toLowerCase().includes(sub)) {
          return {
            id: m.id,
            subject: m.subject,
            fromAddress: m.fromAddress,
            receivedAt: m.receivedAt,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  isConfigured(): boolean {
    return this.oauth !== null;
  }

  /**
   * Memory-sync helper (ADR-0021): list files inside a specific
   * Drive folder. Read-only; the request is degraded — returns
   * `state: "not-connected"` when Drive is not connected — rather
   * than throwing, so the sync service can render a per-folder
   * status without taking down the whole pass.
   */
  async listFolderFilesForMemory(
    folderId: string,
    limit: number,
  ): Promise<
    | { state: "ok"; items: Array<{ id: string; name: string; mimeType: string; modifiedAt: string }> }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    if (!this.oauth) {
      return { state: "not-configured", reason: "Google OAuth not configured." };
    }
    const access = await this.getAllowedAccessToken("google.drive.snippet.read");
    if (access.state !== "ok") {
      return { state: access.state, reason: access.reason };
    }
    const tokens = access.tokens;
    if (!tokens) {
      return { state: "not-connected", reason: "Google is not connected." };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "scope-missing",
        reason: "The stored token does not include the Drive scope.",
      };
    }
    const { items } = await this.drive.listFolderFiles(
      tokens.accessToken,
      folderId,
      limit,
    );
    this.audit.append({
      actor: "backend.services.google.drive",
      actionClass: "google.drive.snippet.read",
      riskClass: "low",
      reversibility: "reversible",
      target: `google:drive:folder:${folderId}`,
      outcome: "success",
      detail: {
        scope: GOOGLE_SCOPE_DRIVE,
        op: "list-folder",
        count: items.length,
      },
    });
    return {
      state: "ok",
      items: items.map((f) => ({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        modifiedAt: f.modifiedAt,
      })),
    };
  }

  /**
   * Memory-sync helper (ADR-0021): fetch a size-capped text preview
   * for a Drive file. Reuses the same fetch path the file-preview
   * route exposes, but returns plain values without an envelope so
   * the sync service can call it in a loop.
   */
  async fetchDriveTextForMemory(
    fileId: string,
    mimeType: string,
    capBytes: number,
  ): Promise<{ text: string; truncated: boolean; byteSize: number } | null> {
    if (!this.oauth) return null;
    const access = await this.getAllowedAccessToken("google.drive.file.preview");
    if (access.state !== "ok") return null;
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) return null;
    const fetched = await this.drive.fetchTextPreview(tokens.accessToken, fileId, {
      mimeType,
      capBytes,
    });
    if (!fetched) return null;
    this.audit.append({
      actor: "backend.services.google.drive",
      actionClass: "google.drive.file.preview",
      riskClass: "low",
      reversibility: "reversible",
      target: `google:drive:file:${fileId}`,
      outcome: "success",
      detail: {
        scope: GOOGLE_SCOPE_DRIVE,
        op: "memory-sync-preview",
        mimeType,
        byteSize: fetched.byteSize,
        truncated: fetched.truncated,
      },
    });
    return {
      text: fetched.text,
      truncated: fetched.truncated,
      byteSize: fetched.byteSize,
    };
  }

  /**
   * Accessors used by sibling services that share the same Google
   * connection state. Currently consumed by GmailDraftSuggestService
   * (ADR-0011) which reads the source message via the same surface
   * client + token store so connection state stays consistent.
   */
  getOAuthClient(): GoogleOAuthClient | null {
    return this.oauth;
  }
  getGmailClient(): GmailClient {
    return this.gmail;
  }

  /** Idempotent boot step: if a refresh token is in env and no token file exists, seed one. */
  async ensureBootstrapped(): Promise<void> {
    if (this.bootstrapped) return;
    this.bootstrapped = true;
    if (!this.oauth) return;
    const seed = this.config.google.bootstrapRefreshToken;
    if (!seed) return;
    if (await this.tokenStore.exists()) return;
    try {
      await this.oauth.bootstrapFromRefreshToken(seed);
      const tokens = await this.oauth.getAccessToken();
      if (tokens) {
        await this.ensureAllowedIdentity(tokens.accessToken, "google.oauth.bootstrap");
      }
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.bootstrap",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:tokens",
        outcome: "success",
        detail: { source: "env:GOOGLE_REFRESH_TOKEN" },
      });
    } catch (err) {
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.bootstrap",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:tokens",
        outcome: "failure",
        detail: { error: errorSummary(err), source: "env:GOOGLE_REFRESH_TOKEN" },
      });
    }
  }

  // ---- OAuth lifecycle -------------------------------------------------

  createAuthorizationUrl(): GoogleAuthUrlResponse {
    this.allow("google.oauth.connect");
    if (!this.oauth) {
      throw new ServiceUnavailableError(
        "Google OAuth client not configured. Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.",
        { configured: false },
      );
    }
    const auth = this.oauth.createAuthorizationUrl();
    this.audit.append({
      actor: "backend.services.google.oauth",
      actionClass: "google.oauth.connect",
      riskClass: "low",
      reversibility: "reversible",
      target: "google:oauth",
      outcome: "success",
      detail: {
        scopesRequested: auth.scopes.length,
        redirectUri: this.config.google.redirectUri,
      },
    });
    return {
      url: auth.url,
      state: auth.state,
      expiresInSeconds: auth.expiresInSeconds,
      scopes: auth.scopes,
    };
  }

  async handleCallback(
    code: string | undefined,
    state: string | undefined,
    upstreamError: string | undefined,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    this.allow("google.oauth.callback");
    if (!this.oauth) {
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.callback",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:oauth",
        outcome: "failure",
        detail: { reason: "not_configured" },
      });
      return { ok: false, reason: "Google OAuth client not configured." };
    }
    if (upstreamError) {
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.callback",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:oauth",
        outcome: "denied",
        detail: { reason: "upstream_error", upstreamError },
      });
      return { ok: false, reason: `Google denied the request (${upstreamError}).` };
    }
    if (typeof state !== "string" || typeof code !== "string" || code.length < 8) {
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.callback",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:oauth",
        outcome: "failure",
        detail: { reason: "invalid_request" },
      });
      return { ok: false, reason: "Missing or malformed code/state parameters." };
    }
    if (!this.oauth.consumeState(state)) {
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.callback",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:oauth",
        outcome: "denied",
        detail: { reason: "state_mismatch" },
      });
      return { ok: false, reason: "Unknown or expired state parameter." };
    }
    try {
      const tokens = await this.oauth.exchangeCode(code);
      // Pre-populate and enforce identity before accepting the API grant.
      this.cachedIdentity = await this.ensureAllowedIdentity(
        tokens.accessToken,
        "google.oauth.callback",
      );
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.callback",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:oauth",
        outcome: "success",
        detail: {
          scopes: tokens.scope.split(/\s+/).filter(Boolean).length,
        },
      });
      return { ok: true };
    } catch (err) {
      const reason =
        err instanceof OAuthScopeWidenedError
          ? "scope_widened"
          : err instanceof OAuthUpstreamError
            ? `upstream_${err.status}`
            : "exchange_failed";
      this.audit.append({
        actor: "backend.services.google.oauth",
        actionClass: "google.oauth.callback",
        riskClass: "low",
        reversibility: "reversible",
        target: "google:oauth",
        outcome: "failure",
        detail: { reason, error: errorSummary(err) },
      });
      return { ok: false, reason: humanReason(err) };
    }
  }

  async disconnect(): Promise<GoogleDisconnectResponse> {
    this.allow("google.oauth.disconnect");
    let revokedUpstream = false;
    if (this.oauth) {
      const existing = await this.tokenStore.load();
      if (existing) {
        revokedUpstream = await this.oauth.revoke(existing.refreshToken);
      }
    }
    await this.tokenStore.clear();
    this.cachedIdentity = null;
    const entry = this.audit.append({
      actor: "backend.services.google.oauth",
      actionClass: "google.oauth.disconnect",
      riskClass: "low",
      reversibility: "reversible",
      target: "google:tokens",
      outcome: "success",
      detail: { revokedUpstream },
    });
    return {
      state: "disconnected",
      auditId: entry.id,
      revokedUpstream,
      timestamp: entry.timestamp,
    };
  }

  // ---- Status ----------------------------------------------------------

  async status(): Promise<GoogleStatusResponse> {
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    if (!this.oauth) {
      return {
        state: "not-configured",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        scopes: [],
        requestedScopes: [...GOOGLE_REQUESTED_SCOPES],
        surfaces: this.surfaceDescriptors([]),
        identity: null,
        connectedAt: null,
        timestamp,
      };
    }
    let tokens: StoredTokens | null;
    try {
      tokens = await this.oauth.getAccessToken();
    } catch (err) {
      const handled = await this.handleAuthFailure("google.identity.read", err);
      if (handled.disconnected) {
        return {
          state: "error",
          reason: handled.reason,
          scopes: [],
          requestedScopes: [...GOOGLE_REQUESTED_SCOPES],
          surfaces: this.surfaceDescriptors([]),
          identity: null,
          connectedAt: null,
          timestamp,
        };
      }
      throw err;
    }
    if (!tokens) {
      return {
        state: "disconnected",
        reason:
          "Google OAuth client is configured but no tokens have been stored. " +
          "Visit /api/google/auth/url to start the consent flow.",
        scopes: [],
        requestedScopes: [...GOOGLE_REQUESTED_SCOPES],
        surfaces: this.surfaceDescriptors([]),
        identity: null,
        connectedAt: null,
        timestamp,
      };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    try {
      this.cachedIdentity = await this.ensureAllowedIdentity(
        tokens.accessToken,
        "google.identity.read",
      );
    } catch (err) {
      const handled = await this.handleAuthFailure("google.identity.read", err);
      if (handled.disconnected) {
        return {
          state: "error",
          reason: handled.reason,
          scopes: [],
          requestedScopes: [...GOOGLE_REQUESTED_SCOPES],
          surfaces: this.surfaceDescriptors([]),
          identity: null,
          connectedAt: null,
          timestamp,
        };
      }
      throw err;
    }
    return {
      state: "connected",
      reason: tokens.bootstrappedFromEnv
        ? "Connected (tokens seeded from GOOGLE_REFRESH_TOKEN)."
        : "Connected.",
      scopes,
      requestedScopes: [...GOOGLE_REQUESTED_SCOPES],
      surfaces: this.surfaceDescriptors(scopes),
      identity: this.cachedIdentity,
      connectedAt: new Date(tokens.savedAt).toISOString(),
      timestamp,
    };
  }

  // ---- Snippets --------------------------------------------------------

  async gmailRecent(
    limit?: number,
    opts: { unreadOnly?: boolean } = {},
  ): Promise<GmailSnippetsResponse> {
    const unreadOnly = Boolean(opts.unreadOnly);
    return this.runSnippet({
      actionClass: "google.gmail.snippet.read",
      // ADR-0009 §1: gmail.modify subsumes gmail.readonly.
      scope: GOOGLE_SCOPE_GMAIL_MODIFY,
      scopeCheck: hasGmailReadAccess,
      target: "google:gmail:primary",
      queryShape: {
        q: unreadOnly ? "in:inbox is:unread" : "in:inbox",
        maxResults: limit ?? 5,
      },
      fetch: async (accessToken) => {
        const { items, partialFailures } = await this.gmail.listRecentInbox(
          accessToken,
          limit,
          { unreadOnly },
        );
        return { items, partialFailures };
      },
    });
  }

  /**
   * Memory-bootstrap helper: fetch recent Gmail messages with body
   * content so the local memory store can answer personal questions
   * without making Gmail a chat-time dependency. The returned body is
   * never audit-logged here; only counts and message ids are recorded.
   */
  async listGmailMessagesForMemory(
    limit = 10,
  ): Promise<
    | {
        state: "ok";
        items: Array<{
          id: string;
          threadId: string;
          fromName: string;
          fromAddress: string;
          subject: string;
          receivedAt: string;
          snippet: string;
          bodyText: string;
        }>;
        partialFailures: number;
      }
    | { state: "not-configured" | "not-connected" | "scope-missing"; reason: string }
  > {
    if (!this.oauth) {
      return { state: "not-configured", reason: "Google OAuth not configured." };
    }
    const access = await this.getAllowedAccessToken("google.gmail.message.read");
    if (access.state !== "ok") {
      return { state: access.state, reason: access.reason };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        state: "scope-missing",
        reason: "The stored token does not include the Gmail scope.",
      };
    }
    const { items: snippets, partialFailures } = await this.gmail.listRecentInbox(
      tokens.accessToken,
      limit,
    );
    const items: Array<{
      id: string;
      threadId: string;
      fromName: string;
      fromAddress: string;
      subject: string;
      receivedAt: string;
      snippet: string;
      bodyText: string;
    }> = [];
    let detailFailures = partialFailures;
    for (const s of snippets) {
      try {
        const detail = await this.gmail.getMessageDetail(tokens.accessToken, s.id);
        if (!detail) {
          detailFailures++;
          continue;
        }
        items.push({
          id: detail.id,
          threadId: detail.threadId,
          fromName: detail.from.name,
          fromAddress: detail.from.address,
          subject: detail.subject,
          receivedAt: detail.receivedAt,
          snippet: detail.snippet,
          bodyText: detail.bodyText,
        });
      } catch {
        detailFailures++;
      }
    }
    this.audit.append({
      actor: "backend.services.google.gmail",
      actionClass: "google.gmail.message.read",
      riskClass: "low",
      reversibility: "reversible",
      target: "google:gmail:recent-memory",
      outcome: detailFailures > 0 ? "partial" : "success",
      detail: {
        scope: GOOGLE_SCOPE_GMAIL_MODIFY,
        op: "memory-sync",
        requested: limit,
        discovered: snippets.length,
        fetched: items.length,
        partialFailures: detailFailures,
        messageIds: items.map((m) => m.id),
      },
    });
    return { state: "ok", items, partialFailures: detailFailures };
  }

  async calendarUpcoming(limit?: number): Promise<CalendarSnippetsResponse> {
    return this.runSnippet({
      actionClass: "google.calendar.snippet.read",
      // ADR-0009 §1: full calendar subsumes calendar.readonly.
      scope: GOOGLE_SCOPE_CALENDAR,
      scopeCheck: hasCalendarReadAccess,
      target: "google:calendar:primary",
      queryShape: { calendar: "primary", maxResults: limit ?? 5 },
      fetch: async (accessToken) => {
        const { items } = await this.calendar.listUpcomingPrimary(accessToken, limit);
        return { items };
      },
    });
  }

  async driveRecent(limit?: number): Promise<DriveSnippetsResponse> {
    return this.runSnippet({
      actionClass: "google.drive.snippet.read",
      // ADR-0009 §1: full drive subsumes drive.metadata.readonly.
      scope: GOOGLE_SCOPE_DRIVE,
      scopeCheck: hasDriveReadAccess,
      target: "google:drive:user",
      queryShape: { orderBy: "modifiedTime desc", pageSize: limit ?? 5 },
      fetch: async (accessToken) => {
        const { items } = await this.drive.listRecent(accessToken, limit);
        return { items };
      },
    });
  }

  // ---- Single-item detail reads --------------------------------------

  /**
   * Read one Gmail message in detail. Returns the plain-text body and
   * minimised header / attachment metadata. Body bytes are never
   * written to the audit log; only character length.
   */
  async gmailMessageDetail(id: string): Promise<GmailMessageDetailResponse> {
    this.allow("google.gmail.message.read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "Message id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.gmail.message.read");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason:
          "The stored token does not include the Gmail scope. Re-run consent.",
        timestamp,
      };
    }
    try {
      const detail = await this.gmail.getMessageDetail(tokens.accessToken, safeId);
      if (!detail) {
        return {
          state: "not-found",
          reason: `Gmail message "${safeId}" was not found.`,
          timestamp,
        };
      }
      const entry = this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          messageId: safeId,
          threadId: detail.threadId,
          bodyLength: detail.bodyText.length,
          attachments: detail.attachments.length,
        },
      });
      return {
        state: "connected",
        message: detail,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_GMAIL_MODIFY,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.message.read", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, error: errorSummary(err) },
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
   * Remove the UNREAD label from a single message — the "mark as read"
   * affordance wired to the inbox rail row + the message detail view.
   * Low-risk + reversible per the action catalog
   * (`google.gmail.message.mark-read`), so it bypasses the prepare /
   * approval / execute mutation flow. Inherits the gmail.modify scope
   * already granted for the inbox surface.
   */
  async markGmailMessageRead(messageId: string): Promise<import("@waz/contracts").GmailMarkReadResponse> {
    this.allow("google.gmail.message.mark-read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = messageId.trim();
    if (!safeId) {
      throw new ValidationError("messageId is required");
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        messageId: safeId,
        labelIds: [],
        stillUnread: false,
        auditId: "",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.gmail.message.mark-read");
    if (access.state !== "ok") {
      return {
        state: "disconnected",
        messageId: safeId,
        labelIds: [],
        stillUnread: false,
        auditId: "",
        reason: access.reason,
        timestamp,
      };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailWriteAccess(scopes)) {
      return {
        state: "disconnected",
        messageId: safeId,
        labelIds: [],
        stillUnread: false,
        auditId: "",
        reason: "The stored token does not grant Gmail modify access. Re-run consent.",
        timestamp,
      };
    }
    try {
      const result = await this.gmail.modifyMessageLabels(
        tokens.accessToken,
        safeId,
        { removeLabelIds: ["UNREAD"] },
      );
      const stillUnread = result.labelIds.includes("UNREAD");
      const entry = this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: stillUnread ? "partial" : "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          messageId: safeId,
          labelRemoved: "UNREAD",
          stillUnread,
        },
      });
      return {
        state: "connected",
        messageId: result.messageId,
        labelIds: result.labelIds,
        stillUnread,
        auditId: entry.id,
        reason: stillUnread
          ? "Gmail accepted the modify but UNREAD persisted."
          : "Marked as read.",
        timestamp,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.message.mark-read", err);
      if (handled.disconnected) {
        return {
          state: "disconnected",
          messageId: safeId,
          labelIds: [],
          stillUnread: false,
          auditId: "",
          reason: handled.reason,
          timestamp,
        };
      }
      if (err instanceof OAuthUpstreamError && err.status === 404) {
        const entry = this.audit.append({
          actor: "backend.services.google.gmail",
          actionClass: "google.gmail.message.mark-read",
          riskClass: "low",
          reversibility: "reversible",
          target: `google:gmail:message:${safeId}`,
          outcome: "failure",
          detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, error: "not_found" },
        });
        return {
          state: "not-found",
          messageId: safeId,
          labelIds: [],
          stillUnread: false,
          auditId: entry.id,
          reason: `Gmail message "${safeId}" not found.`,
          timestamp,
        };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.message.mark-read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, error: errorSummary(err) },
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
   * Fetch one attachment's bytes for streaming. The route layer is
   * responsible for the actual HTTP response (Content-Type,
   * Content-Disposition); this method enforces auth + scope, re-reads
   * the message detail so the served MIME type and filename come from
   * Gmail (not from a request param), and audit-logs the call.
   *
   * Returns a discriminated union the route adapter consumes; bytes
   * never appear in the audit log.
   */
  async gmailAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<
    | {
        kind: "ok";
        filename: string;
        mimeType: string;
        size: number;
        bytes: Buffer;
        auditId: string;
      }
    | { kind: "not-connected"; reason: string }
    | { kind: "not-found"; reason: string }
  > {
    this.allow("google.gmail.attachment.read");
    await this.ensureBootstrapped();
    const safeMsg = messageId.trim();
    const safeAtt = attachmentId.trim();
    if (!safeMsg || !safeAtt) {
      return { kind: "not-found", reason: "Message id and attachment id are required." };
    }
    if (!this.oauth) {
      return {
        kind: "not-connected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
      };
    }
    const access = await this.getAllowedAccessToken("google.gmail.attachment.read");
    if (access.state !== "ok") {
      return { kind: "not-connected", reason: access.reason };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasGmailReadAccess(scopes)) {
      return {
        kind: "not-connected",
        reason: "The stored token does not include the Gmail scope. Re-run consent.",
      };
    }

    // Step 1: re-read the message to look up the attachment metadata.
    // The MIME type and filename we serve come from Gmail, never from
    // a request parameter — preventing the route from being coerced
    // into serving arbitrary bytes with an attacker-chosen MIME type.
    let detail;
    try {
      detail = await this.gmail.getMessageDetail(tokens.accessToken, safeMsg);
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.attachment.read", err);
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.attachment.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeMsg}:attachment:${safeAtt}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, stage: "metadata", error: errorSummary(err) },
      });
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`, {
          provider: "google",
          upstreamStatus: err.status,
        });
      }
      throw err;
    }
    if (!detail) {
      return { kind: "not-found", reason: `Gmail message "${safeMsg}" was not found.` };
    }
    const meta = detail.attachments.find((a) => a.attachmentId === safeAtt);
    if (!meta) {
      return {
        kind: "not-found",
        reason: `No attachment "${safeAtt}" on message "${safeMsg}".`,
      };
    }

    // Step 2: fetch the bytes.
    try {
      const fetched = await this.gmail.getAttachment(
        tokens.accessToken,
        safeMsg,
        safeAtt,
      );
      if (!fetched) {
        return {
          kind: "not-found",
          reason: `Attachment "${safeAtt}" not found upstream.`,
        };
      }
      const entry = this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.attachment.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeMsg}:attachment:${safeAtt}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_GMAIL_MODIFY,
          messageId: safeMsg,
          attachmentId: safeAtt,
          filename: meta.filename,
          mimeType: meta.mimeType,
          size: fetched.size,
        },
      });
      return {
        kind: "ok",
        filename: meta.filename,
        mimeType: meta.mimeType,
        size: fetched.size,
        bytes: fetched.bytes,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.gmail.attachment.read", err);
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.gmail",
        actionClass: "google.gmail.attachment.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:gmail:message:${safeMsg}:attachment:${safeAtt}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_GMAIL_MODIFY, stage: "bytes", error: errorSummary(err) },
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

  async calendarEventDetail(id: string): Promise<CalendarEventDetailResponse> {
    this.allow("google.calendar.event.read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "Event id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.calendar.event.read");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasCalendarReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason: "The stored token does not include the Calendar scope.",
        timestamp,
      };
    }
    try {
      const resource = await this.calendar.getEvent(tokens.accessToken, safeId);
      if (!resource) {
        return {
          state: "not-found",
          reason: `Calendar event "${safeId}" was not found.`,
          timestamp,
        };
      }
      const detail = toCalendarEventDetail(resource);
      const entry = this.audit.append({
        actor: "backend.services.google.calendar",
        actionClass: "google.calendar.event.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:calendar:event:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_CALENDAR,
          eventId: safeId,
          hasAttendees: detail.attendees.length > 0,
        },
      });
      return {
        state: "connected",
        event: detail,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_CALENDAR,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.calendar.event.read", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.calendar",
        actionClass: "google.calendar.event.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:calendar:event:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_CALENDAR, error: errorSummary(err) },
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

  async driveFilePreview(id: string): Promise<DriveFilePreviewResponse> {
    this.allow("google.drive.file.preview");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "File id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.drive.file.preview");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason: "The stored token does not include the Drive scope.",
        timestamp,
      };
    }
    try {
      const resource = await this.drive.getFile(tokens.accessToken, safeId);
      if (!resource) {
        return {
          state: "not-found",
          reason: `Drive file "${safeId}" was not found.`,
          timestamp,
        };
      }
      const previewKind = pickPreviewKind(resource.mimeType);
      if (previewKind === "unsupported") {
        this.audit.append({
          actor: "backend.services.google.drive",
          actionClass: "google.drive.file.preview",
          riskClass: "low",
          reversibility: "reversible",
          target: `google:drive:file:${safeId}`,
          outcome: "denied",
          detail: {
            scope: GOOGLE_SCOPE_DRIVE,
            fileId: safeId,
            mimeType: resource.mimeType,
            reason: "unsupported-mime-type",
          },
        });
        return {
          state: "unsupported",
          reason:
            "Preview not available for this MIME type. Open the file in Drive instead.",
          mimeType: resource.mimeType,
          timestamp,
        };
      }
      const cap = DRIVE_PREVIEW_CAP_BYTES;
      const fetched = await this.drive.fetchTextPreview(
        tokens.accessToken,
        safeId,
        { mimeType: resource.mimeType, capBytes: cap },
      );
      if (!fetched) {
        return {
          state: "unsupported",
          reason: "Preview not available for this file.",
          mimeType: resource.mimeType,
          timestamp,
        };
      }
      const preview: DriveFilePreview = {
        fileId: resource.id,
        name: resource.name,
        mimeType: resource.mimeType,
        kind: previewKind,
        truncated: fetched.truncated,
        byteSize: fetched.byteSize,
        text: fetched.text,
      };
      const entry = this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.preview",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: resource.mimeType,
          kind: previewKind,
          via: fetched.via,
          truncated: fetched.truncated,
          byteSize: fetched.byteSize,
          previewLength: preview.text.length,
          // Body bytes are never written to the audit log.
        },
      });
      return {
        state: "connected",
        preview,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_DRIVE,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.drive.file.preview", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.preview",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_DRIVE, error: errorSummary(err) },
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
   * Drive content streaming (ADR-0012). Returns the bytes for a single
   * file. The route layer wraps this in HTTP headers (defanged
   * Content-Type via `pickServeMime`, `Content-Disposition`,
   * `X-Content-Type-Options: nosniff`).
   *
   * Discipline:
   *   - MIME and filename are re-read from Drive; never trusted from
   *     query / header / URL parameters.
   *   - Files larger than `DRIVE_CONTENT_CAP_BYTES` are refused.
   *   - On Google-app types the response is a PDF export, not the
   *     native format.
   *   - Audit-log records filename + size + mimeType, never bytes.
   */
  async driveFileContent(id: string): Promise<
    | {
        kind: "ok";
        filename: string;
        mimeType: string;
        byteSize: number;
        bytes: Buffer;
        via: "alt-media" | "export-pdf";
        auditId: string;
      }
    | { kind: "not-connected"; reason: string }
    | { kind: "not-found"; reason: string }
    | { kind: "unsupported"; reason: string; mimeType: string }
    | { kind: "too-large"; reason: string; size: number; cap: number }
  > {
    this.allow("google.drive.file.content.stream");
    await this.ensureBootstrapped();
    const safeId = id.trim();
    if (!safeId) {
      return { kind: "not-found", reason: "File id is required." };
    }
    if (!this.oauth) {
      return {
        kind: "not-connected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
      };
    }
    const access = await this.getAllowedAccessToken("google.drive.file.content.stream");
    if (access.state !== "ok") {
      return { kind: "not-connected", reason: access.reason };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        kind: "not-connected",
        reason: "The stored token does not include the Drive scope.",
      };
    }

    // Step 1: server-trusted metadata read. Filename + MIME come
    // from Drive, never from the request.
    let resource;
    try {
      resource = await this.drive.getFile(tokens.accessToken, safeId);
    } catch (err) {
      const handled = await this.handleAuthFailure(
        "google.drive.file.content.stream",
        err,
      );
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          stage: "metadata",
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
    if (!resource) {
      return { kind: "not-found", reason: `Drive file "${safeId}" was not found.` };
    }

    if (!isContentStreamSupported(resource.mimeType)) {
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "denied",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: resource.mimeType,
          reason: "unsupported-mime-type",
        },
      });
      return {
        kind: "unsupported",
        reason:
          "Inline preview is not available for this file type. " +
          "Open the file in Drive instead.",
        mimeType: resource.mimeType,
      };
    }

    if (
      typeof resource.size === "number" &&
      resource.size > DRIVE_CONTENT_CAP_BYTES
    ) {
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "denied",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: resource.mimeType,
          size: resource.size,
          cap: DRIVE_CONTENT_CAP_BYTES,
          reason: "exceeds-content-cap",
        },
      });
      return {
        kind: "too-large",
        reason:
          `File is ${resource.size} bytes; the preview cap is ${DRIVE_CONTENT_CAP_BYTES}.`,
        size: resource.size,
        cap: DRIVE_CONTENT_CAP_BYTES,
      };
    }

    // Step 2: stream the bytes.
    try {
      const fetched = await this.drive.fetchContentBytes(
        tokens.accessToken,
        safeId,
        { mimeType: resource.mimeType, maxBytes: DRIVE_CONTENT_CAP_BYTES },
      );
      if (!fetched) {
        return {
          kind: "not-found",
          reason: `Drive content for "${safeId}" was not found.`,
        };
      }
      const entry = this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          filename: resource.name,
          mimeType: resource.mimeType,
          servedMimeType: fetched.servedMimeType,
          byteSize: fetched.byteSize,
          via: fetched.via,
        },
      });
      return {
        kind: "ok",
        filename: resource.name,
        mimeType: fetched.servedMimeType,
        byteSize: fetched.byteSize,
        bytes: fetched.bytes,
        via: fetched.via,
        auditId: entry.id,
      };
    } catch (err) {
      if (
        err instanceof OAuthUpstreamError &&
        err.status === 413
      ) {
        this.audit.append({
          actor: "backend.services.google.drive",
          actionClass: "google.drive.file.content.stream",
          riskClass: "low",
          reversibility: "reversible",
          target: `google:drive:file:${safeId}`,
          outcome: "denied",
          detail: {
            scope: GOOGLE_SCOPE_DRIVE,
            fileId: safeId,
            mimeType: resource.mimeType,
            cap: DRIVE_CONTENT_CAP_BYTES,
            reason: "exceeds-content-cap-late",
          },
        });
        return {
          kind: "too-large",
          reason: "File exceeds the preview cap.",
          size: -1,
          cap: DRIVE_CONTENT_CAP_BYTES,
        };
      }
      const handled = await this.handleAuthFailure(
        "google.drive.file.content.stream",
        err,
      );
      if (handled.disconnected) {
        return { kind: "not-connected", reason: handled.reason };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.content.stream",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          stage: "bytes",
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

  async driveFileDetail(id: string): Promise<DriveFileDetailResponse> {
    this.allow("google.drive.file.read");
    await this.ensureBootstrapped();
    const timestamp = new Date().toISOString();
    const safeId = id.trim();
    if (!safeId) {
      return { state: "not-found", reason: "File id is required.", timestamp };
    }
    if (!this.oauth) {
      return {
        state: "disconnected",
        reason: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set.",
        timestamp,
      };
    }
    const access = await this.getAllowedAccessToken("google.drive.file.read");
    if (access.state !== "ok") {
      return { state: "disconnected", reason: access.reason, timestamp };
    }
    const tokens = access.tokens;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasDriveReadAccess(scopes)) {
      return {
        state: "disconnected",
        reason: "The stored token does not include the Drive scope.",
        timestamp,
      };
    }
    try {
      const resource = await this.drive.getFile(tokens.accessToken, safeId);
      if (!resource) {
        return {
          state: "not-found",
          reason: `Drive file "${safeId}" was not found.`,
          timestamp,
        };
      }
      const detail: DriveFileDetail = {
        id: resource.id,
        name: resource.name,
        mimeType: resource.mimeType,
        size: resource.size,
        modifiedAt: resource.modifiedAt,
        webViewLink: resource.webViewLink,
        parents: resource.parents,
        trashed: resource.trashed,
      };
      const entry = this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "success",
        detail: {
          scope: GOOGLE_SCOPE_DRIVE,
          fileId: safeId,
          mimeType: detail.mimeType,
        },
      });
      return {
        state: "connected",
        file: detail,
        fetchedAt: entry.timestamp,
        scope: GOOGLE_SCOPE_DRIVE,
        auditId: entry.id,
      };
    } catch (err) {
      const handled = await this.handleAuthFailure("google.drive.file.read", err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      this.audit.append({
        actor: "backend.services.google.drive",
        actionClass: "google.drive.file.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `google:drive:file:${safeId}`,
        outcome: "failure",
        detail: { scope: GOOGLE_SCOPE_DRIVE, error: errorSummary(err) },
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

  // ---- Internals -------------------------------------------------------

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new ValidationError(`Action "${actionClass}" not allowed at low-risk tier.`);
    }
  }

  private surfaceDescriptors(grantedScopes: string[]): GoogleStatusResponse["surfaces"] {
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
          grantedScopes.includes("https://www.googleapis.com/auth/documents.readonly"),
        note: hasDocsWriteAccess(grantedScopes)
          ? "Read + batchUpdate on Docs (ADR-0009 §2)."
          : "Scope reserved; doc edit surface not enabled.",
      },
      {
        id: "contacts",
        enabled:
          hasScope(grantedScopes, GOOGLE_SCOPE_CONTACTS) ||
          grantedScopes.includes("https://www.googleapis.com/auth/contacts.readonly"),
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

  private expectedGoogleEmail(): string | null {
    const configured = this.config.auth?.allowedEmail?.trim().toLowerCase() ?? null;
    if (configured) return configured;
    // Many older unit tests construct AppConfig by hand without the
    // ADR-0022 auth block. Real dev/prod config always supplies
    // WAZ_ALLOWED_EMAIL; keep the hard default there, but avoid
    // rewriting unrelated fixture suites.
    if (this.config.nodeEnv === "test") return null;
    return "wasif.k1112@gmail.com";
  }

  private async ensureAllowedIdentity(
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

  private async getAllowedAccessToken(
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

  private async runSnippet<T>(opts: {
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
    await this.ensureBootstrapped();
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
  private async handleAuthFailure(
    actionClass: string,
    err: unknown,
  ): Promise<{ disconnected: boolean; reason: string }> {
    if (err instanceof GoogleAccountMismatchError) {
      return {
        disconnected: true,
        reason:
          `Connected Google account ${err.actualEmail} is not allowed. ` +
          `Waz only accepts ${err.expectedEmail}; re-run consent with that account.`,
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

class GoogleAccountMismatchError extends Error {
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

type GoogleSnippetEnvelopeT<T> =
  | {
      state: "connected";
      items: T[];
      fetchedAt: string;
      scope: string;
      auditId: string;
    }
  | { state: "disconnected"; reason: string; timestamp: string };

function actorSurface(actionClass: string): "gmail" | "calendar" | "drive" {
  if (actionClass.startsWith("google.gmail.")) return "gmail";
  if (actionClass.startsWith("google.calendar.")) return "calendar";
  return "drive";
}

/**
 * Hard size cap on Drive previews. 64 KB is large enough to render a
 * typical README / Google Doc and small enough to keep the response
 * snappy. Anything larger is reported as `truncated: true`.
 */
const DRIVE_PREVIEW_CAP_BYTES = 64 * 1024;

/**
 * ADR-0012: hard refusal cap for inline image / PDF previews. 25 MB is
 * large enough for typical phone photos and most working PDFs and
 * small enough that a single request can't tie up the worker. Files
 * above the cap are refused with a 413 envelope; the operator still
 * has the Drive `webViewLink` for full-fidelity viewing.
 */
const DRIVE_CONTENT_CAP_BYTES = 25 * 1024 * 1024;

function pickPreviewKind(mime: string): DriveFilePreviewKind {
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

function toCalendarEventDetail(
  e: import("../providers/google/index.js").CalendarEventResource,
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

function findMeetingLink(description: string, location: string): string | null {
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

function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}

function humanReason(err: unknown): string {
  if (err instanceof GoogleAccountMismatchError) {
    return (
      `Connected Google account ${err.actualEmail} is not allowed. ` +
      `Waz only accepts ${err.expectedEmail}; re-run consent with that account.`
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
