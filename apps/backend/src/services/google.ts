import type {
  CalendarSnippetsResponse,
  DriveSnippetsResponse,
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
  GOOGLE_SCOPE_CALENDAR_READONLY,
  GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
  GOOGLE_SCOPE_GMAIL_READONLY,
  GoogleOAuthClient,
  OAuthScopeWidenedError,
  OAuthUpstreamError,
  CalendarClient,
  DriveClient,
  FileTokenStore,
  GmailClient,
  hasScope,
  type StoredTokens,
  type TokenStore,
} from "../providers/google/index.js";

import type { ApprovalsService } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import { GmailSendService } from "./gmail-send.js";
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
  private bootstrapped = false;
  /** Cached identity for the current connection; null until first read. */
  private cachedIdentity: GoogleIdentity | null = null;
  readonly gmailSend: GmailSendService;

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
      this.cachedIdentity = await this.oauth.fetchIdentity(tokens.accessToken);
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
    const tokens = await this.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      return { items: [], note: "Google is not connected.", attempted: false };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasScope(scopes, "https://www.googleapis.com/auth/drive.metadata.readonly")) {
      return {
        items: [],
        note: "Drive metadata scope is missing. Re-run consent to enable resume detection.",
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
          scope: "https://www.googleapis.com/auth/drive.metadata.readonly",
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
    const tokens = await this.oauth.getAccessToken().catch(() => null);
    if (!tokens) return null;
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasScope(scopes, GOOGLE_SCOPE_GMAIL_READONLY)) return null;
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
      // Pre-populate identity so the status endpoint can show it right away.
      try {
        this.cachedIdentity = await this.oauth.fetchIdentity(tokens.accessToken);
      } catch {
        this.cachedIdentity = null;
      }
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
    const tokens = await this.tokenStore.load();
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
    // Try to populate identity if we don't already have it. Failures here
    // become an error state — the tokens may have been revoked upstream.
    if (!this.cachedIdentity) {
      try {
        const t = await this.oauth.getAccessToken();
        if (t) this.cachedIdentity = await this.oauth.fetchIdentity(t.accessToken);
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
      }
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

  async gmailRecent(limit?: number): Promise<GmailSnippetsResponse> {
    return this.runSnippet({
      actionClass: "google.gmail.snippet.read",
      scope: GOOGLE_SCOPE_GMAIL_READONLY,
      target: "google:gmail:primary",
      queryShape: { q: "in:inbox", maxResults: limit ?? 5 },
      fetch: async (accessToken) => {
        const { items, partialFailures } = await this.gmail.listRecentInbox(
          accessToken,
          limit,
        );
        return { items, partialFailures };
      },
    });
  }

  async calendarUpcoming(limit?: number): Promise<CalendarSnippetsResponse> {
    return this.runSnippet({
      actionClass: "google.calendar.snippet.read",
      scope: GOOGLE_SCOPE_CALENDAR_READONLY,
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
      scope: GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
      target: "google:drive:user",
      queryShape: { orderBy: "modifiedTime desc", pageSize: limit ?? 5 },
      fetch: async (accessToken) => {
        const { items } = await this.drive.listRecent(accessToken, limit);
        return { items };
      },
    });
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
        enabled: hasScope(grantedScopes, GOOGLE_SCOPE_GMAIL_READONLY),
        note: "Read-only recent inbox snippets (no body access beyond Gmail's snippet field).",
      },
      {
        id: "gmail-send",
        enabled: hasScope(grantedScopes, "https://www.googleapis.com/auth/gmail.send"),
        note:
          "Per-action approval-gated plain-text send from the connected account (ADR-0006). " +
          "Disabled until re-consent grants the gmail.send scope.",
      },
      {
        id: "calendar",
        enabled: hasScope(grantedScopes, GOOGLE_SCOPE_CALENDAR_READONLY),
        note: "Read-only upcoming events on the primary calendar.",
      },
      {
        id: "drive",
        enabled: hasScope(
          grantedScopes,
          GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
        ),
        note: "Read-only recent file metadata. No file content.",
      },
      {
        id: "docs",
        enabled: grantedScopes.includes(
          "https://www.googleapis.com/auth/documents.readonly",
        ),
        note: "Scope reserved; doc snippet endpoint not yet exposed.",
      },
      {
        id: "contacts",
        enabled: grantedScopes.includes(
          "https://www.googleapis.com/auth/contacts.readonly",
        ),
        note: "Scope reserved; sender-name resolver not yet exposed.",
      },
      {
        id: "maps",
        enabled: false,
        note:
          "Not authorized in the foundation slice. Maps / location are tracked as a " +
          "future integration (docs/integrations/google.md §10) and require a " +
          "separate ADR before any code is written.",
      },
    ];
  }

  private async runSnippet<T>(opts: {
    actionClass:
      | "google.gmail.snippet.read"
      | "google.calendar.snippet.read"
      | "google.drive.snippet.read";
    scope: string;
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
    let tokens: StoredTokens | null;
    try {
      tokens = await this.oauth.getAccessToken();
    } catch (err) {
      const handled = await this.handleAuthFailure(opts.actionClass, err);
      if (handled.disconnected) {
        return { state: "disconnected", reason: handled.reason, timestamp };
      }
      throw err;
    }
    if (!tokens) {
      return {
        state: "disconnected",
        reason: "Google is not connected. Visit /api/google/auth/url to start consent.",
        timestamp,
      };
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!hasScope(scopes, opts.scope)) {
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

function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}

function humanReason(err: unknown): string {
  if (err instanceof OAuthScopeWidenedError) {
    return "Google returned a token with forbidden scopes. Re-run consent without expanding scopes.";
  }
  if (err instanceof OAuthUpstreamError) {
    return `Google rejected the OAuth exchange (HTTP ${err.status}).`;
  }
  return "Google OAuth exchange failed.";
}
