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
import { GoogleGmailReadService } from "./gmail-read.js";
import { errorSummary, toCalendarEventDetail } from "./identity.js";

export class GoogleCalendarReadService extends GoogleGmailReadService {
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


}
