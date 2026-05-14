/**
 * Google connector — public surface.
 *
 * The backend service in services/google.ts depends only on this
 * index; that is the seam the runtime gateway will eventually take
 * over (per integrations/google/README.md).
 */

export { FileTokenStore, InMemoryTokenStore } from "./token-store.js";
export type { StoredTokens, TokenStore } from "./token-store.js";
export {
  GoogleOAuthClient,
  OAuthScopeWidenedError,
  OAuthUpstreamError,
  type GoogleOAuthConfig,
  type OAuthAuthorizeUrl,
} from "./oauth-client.js";
export { CalendarClient, DriveClient, GmailClient } from "./surfaces.js";
export {
  GOOGLE_REQUESTED_SCOPES,
  GOOGLE_SCOPE_CALENDAR_READONLY,
  GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
  GOOGLE_SCOPE_GMAIL_READONLY,
  GOOGLE_SCOPE_GMAIL_SEND,
  hasScope,
  validateScopeString,
} from "./scopes.js";
