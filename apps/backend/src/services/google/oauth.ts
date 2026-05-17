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

import type { AppConfig } from "../../config.js";
import { ServiceUnavailableError, UpstreamError, ValidationError } from "../../errors.js";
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
} from "../../providers/google/index.js";
import { isContentStreamSupported } from "../../providers/google/surfaces.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import { GmailSendService } from "../gmail-send.js";
import { GoogleMutationsService } from "../google-mutations.js";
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
import { GoogleIdentityService } from "./identity.js";
import { errorSummary, humanReason } from "./identity.js";

export class GoogleOAuthFlowService extends GoogleIdentityService {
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
      const networkReason = networkErrorReason(err);
      if (networkReason) {
        return {
          state: "error",
          reason: networkReason,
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
      const networkReason = networkErrorReason(err);
      if (networkReason) {
        return {
          state: "error",
          reason: networkReason,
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


}

/**
 * Detect a raw outbound-network failure (no DNS, no route, no TCP) so
 * `status()` can surface it as a structured `error` state instead of
 * throwing into the route's generic 500 handler. The most common
 * trigger is Docker Desktop losing its bridge to the host network
 * when a VPN captures the 172.x range — without this, the home page
 * mis-renders the outage as a permissions problem.
 */
function networkErrorReason(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const visited = new Set<unknown>();
  let cursor: unknown = err;
  while (cursor && typeof cursor === "object" && !visited.has(cursor)) {
    visited.add(cursor);
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === "string") {
      const upper = code.toUpperCase();
      if (
        upper === "ETIMEDOUT" ||
        upper === "ENOTFOUND" ||
        upper === "ECONNREFUSED" ||
        upper === "ENETUNREACH" ||
        upper === "EHOSTUNREACH" ||
        upper === "EAI_AGAIN"
      ) {
        return `Backend cannot reach Google (${upper}). Check the backend's outbound network — under Docker, restart Docker Desktop and disable any VPN that captures 172.x routes.`;
      }
    }
    cursor = (cursor as { cause?: unknown }).cause;
  }
  const message = (err as { message?: unknown }).message;
  if (typeof message === "string" && message.toLowerCase().includes("fetch failed")) {
    return "Backend cannot reach Google (network unreachable from backend). Check the backend's outbound network — under Docker, restart Docker Desktop and disable any VPN that captures 172.x routes.";
  }
  return null;
}
