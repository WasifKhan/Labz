/**
 * Authorized Google OAuth scopes for the foundation slice.
 *
 * Authoritative references:
 *   - docs/integrations/google.md §3
 *   - docs/adr/0004-google-oauth-foundation.md §1 (read-only surfaces)
 *   - docs/adr/0006-gmail-send-authorized.md §1  (gmail.send only)
 *
 * Adding a scope here without an ADR update is a bug. Removing a
 * scope is safe — the consent flow will simply not request it.
 *
 * Hard rule: every scope listed here is either READ-ONLY (ADR-0004)
 * or the narrowly-authorized `gmail.send` (ADR-0006). Any other
 * write scope is forbidden — see `FORBIDDEN_SCOPE_FRAGMENTS`.
 */

export const GOOGLE_SCOPE_IDENTITY = ["openid", "email", "profile"] as const;
export const GOOGLE_SCOPE_GMAIL_READONLY =
  "https://www.googleapis.com/auth/gmail.readonly" as const;
export const GOOGLE_SCOPE_GMAIL_SEND =
  "https://www.googleapis.com/auth/gmail.send" as const;
export const GOOGLE_SCOPE_CALENDAR_READONLY =
  "https://www.googleapis.com/auth/calendar.readonly" as const;
export const GOOGLE_SCOPE_DRIVE_METADATA_READONLY =
  "https://www.googleapis.com/auth/drive.metadata.readonly" as const;
export const GOOGLE_SCOPE_DOCS_READONLY =
  "https://www.googleapis.com/auth/documents.readonly" as const;
export const GOOGLE_SCOPE_CONTACTS_READONLY =
  "https://www.googleapis.com/auth/contacts.readonly" as const;

export const GOOGLE_REQUESTED_SCOPES: readonly string[] = [
  ...GOOGLE_SCOPE_IDENTITY,
  GOOGLE_SCOPE_GMAIL_READONLY,
  GOOGLE_SCOPE_GMAIL_SEND,
  GOOGLE_SCOPE_CALENDAR_READONLY,
  GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_CONTACTS_READONLY,
];

/**
 * A scope that, if it ever appears in a token's `scope` string,
 * indicates the consent flow widened beyond what an ADR allows.
 * The caller should refuse to act on such a token.
 *
 * `gmail.send` is intentionally absent — it is authorized by
 * ADR-0006. `gmail.modify`, `gmail.compose`, and `gmail.labels`
 * remain forbidden because they grant more than send (modify a
 * label, create a draft, manage labels).
 */
const FORBIDDEN_SCOPE_FRAGMENTS: readonly string[] = [
  "gmail.modify",
  "gmail.compose",
  "gmail.labels",
  "drive.file",
  "auth/drive ",
  "auth/drive$",
  "auth/calendar ",
  "auth/calendar$",
  "calendar.events",
  "contacts ",
  "contacts$",
];

export function validateScopeString(scope: string | null | undefined): {
  ok: boolean;
  granted: string[];
  forbidden: string[];
} {
  const granted = (scope ?? "")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const forbidden = granted.filter((g) =>
    FORBIDDEN_SCOPE_FRAGMENTS.some((bad) => {
      if (bad.endsWith("$")) return g === `https://www.googleapis.com/${bad.slice(0, -1)}`;
      if (bad.endsWith(" ")) {
        const base = `https://www.googleapis.com/${bad.trim()}`;
        return g === base;
      }
      return g.includes(bad);
    }),
  );
  return { ok: forbidden.length === 0, granted, forbidden };
}

export function hasScope(granted: string[], required: string): boolean {
  return granted.includes(required);
}
