/**
 * Authorized Google OAuth scopes (ADR-0009 §1).
 *
 * Authoritative references:
 *   - docs/integrations/google.md §3
 *   - docs/adr/0004-google-oauth-foundation.md (read-only foundation)
 *   - docs/adr/0006-gmail-send-authorized.md  (gmail.send precedent)
 *   - docs/adr/0009-google-comprehensive-mutation.md §1
 *
 * Adding a scope here without an ADR update is a bug. Removing a
 * scope is safe — the consent flow will simply not request it.
 *
 * ADR-0009 §1 authorizes exactly six scopes:
 *   - `openid email profile` (identity, unchanged from ADR-0004)
 *   - `gmail.modify`         (subsumes readonly, send, compose, labels)
 *   - `calendar`             (full read/write/delete primary calendar)
 *   - `drive`                (full read/write/delete on My Drive)
 *   - `documents`            (full read/write on Docs)
 *   - `contacts`             (full read/write on Contacts)
 *
 * `FORBIDDEN_SCOPE_FRAGMENTS` continues to enforce §5.1 of the root
 * `CLAUDE.md` — the allowlist never widens silently. Its job is now:
 * block scopes wider / admin-level than ADR-0009 authorized.
 */

// ---------- Identity (ADR-0004 §1, unchanged) ----------
export const GOOGLE_SCOPE_IDENTITY = ["openid", "email", "profile"] as const;

// ---------- Read-only constants (kept for reference and audit-log tagging) ----------
// These scopes are SUBSUMED by the wider ADR-0009 §1 scopes — they
// are not in the requested-scope set, but the constants remain so
// older audit-log entries / status payloads keep their canonical
// scope string and so callers can document which surface they read.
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

// ---------- ADR-0009 §1 narrow per-surface scopes ----------
export const GOOGLE_SCOPE_GMAIL_MODIFY =
  "https://www.googleapis.com/auth/gmail.modify" as const;
export const GOOGLE_SCOPE_CALENDAR =
  "https://www.googleapis.com/auth/calendar" as const;
export const GOOGLE_SCOPE_DRIVE =
  "https://www.googleapis.com/auth/drive" as const;
export const GOOGLE_SCOPE_DOCUMENTS =
  "https://www.googleapis.com/auth/documents" as const;
export const GOOGLE_SCOPE_CONTACTS =
  "https://www.googleapis.com/auth/contacts" as const;

/**
 * The exact scope set the consent flow will request. Per ADR-0009 §1
 * this is the universe of Google scopes Waz is authorized to mint
 * tokens against. Expansion requires a new ADR.
 */
export const GOOGLE_REQUESTED_SCOPES: readonly string[] = [
  ...GOOGLE_SCOPE_IDENTITY,
  GOOGLE_SCOPE_GMAIL_MODIFY,
  GOOGLE_SCOPE_CALENDAR,
  GOOGLE_SCOPE_DRIVE,
  GOOGLE_SCOPE_DOCUMENTS,
  GOOGLE_SCOPE_CONTACTS,
];

/**
 * A scope that, if it ever appears in a token's `scope` string,
 * indicates the consent flow widened beyond what ADR-0009 authorized.
 * The caller refuses to act on such a token.
 *
 * ADR-0009 §1 "still forbidden" list, encoded as fragments. Format:
 *   - bare substring: matched anywhere in the scope string
 *   - trailing space: matched as exact scope `https://www.googleapis.com/<frag>`
 *   - trailing `$`:   matched as exact scope `https://www.googleapis.com/<frag without $>`
 *
 * `gmail.modify`, `auth/drive`, `auth/calendar`, `auth/documents`,
 * `auth/contacts` are intentionally absent — ADR-0009 §1 lifts them.
 * Anything narrower (gmail.readonly, gmail.send, …) is subsumed by
 * the wider authorized scope and is also allowed.
 */
const FORBIDDEN_SCOPE_FRAGMENTS: readonly string[] = [
  // Workspace admin surfaces — never authorized.
  "admin.directory",
  "admin.reports",
  "admin.datatransfer",
  "admin.",
  // Apps Script / Drive scripting — never authorized.
  "drive.scripts",
  // Gmail metadata (push / Pub-Sub watch) — never authorized.
  "gmail.metadata",
  // Gmail settings surfaces — account-config changes are §12-blocked.
  "gmail.settings.basic",
  "gmail.settings.sharing",
  // Shared-drive-only scope (My Drive is the authorized scope).
  "drive.appdata",
  // Domain-wide delegation / service-account impersonation. The
  // string never appears in a user OAuth response, but defence in
  // depth is cheap.
  "iam.",
  "cloud-platform",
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

/**
 * Surface-level scope check that respects ADR-0009's "wider scope
 * subsumes the narrower one" rule on Google's side. Used by service
 * methods that historically asked for the readonly scope but should
 * accept the modify/full-write scope as sufficient.
 */
export function hasGmailReadAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_GMAIL_MODIFY) || hasScope(granted, GOOGLE_SCOPE_GMAIL_READONLY);
}
export function hasGmailWriteAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_GMAIL_MODIFY);
}
export function hasGmailSendAccess(granted: string[]): boolean {
  // gmail.modify subsumes gmail.send per ADR-0009 §1.
  return hasScope(granted, GOOGLE_SCOPE_GMAIL_MODIFY) || hasScope(granted, GOOGLE_SCOPE_GMAIL_SEND);
}
export function hasCalendarReadAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_CALENDAR) || hasScope(granted, GOOGLE_SCOPE_CALENDAR_READONLY);
}
export function hasCalendarWriteAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_CALENDAR);
}
export function hasDriveReadAccess(granted: string[]): boolean {
  return (
    hasScope(granted, GOOGLE_SCOPE_DRIVE) ||
    hasScope(granted, GOOGLE_SCOPE_DRIVE_METADATA_READONLY)
  );
}
export function hasDriveWriteAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_DRIVE);
}
export function hasDocsReadAccess(granted: string[]): boolean {
  return (
    hasScope(granted, GOOGLE_SCOPE_DOCUMENTS) ||
    hasScope(granted, GOOGLE_SCOPE_DOCS_READONLY)
  );
}
export function hasDocsWriteAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_DOCUMENTS);
}
export function hasContactsReadAccess(granted: string[]): boolean {
  return (
    hasScope(granted, GOOGLE_SCOPE_CONTACTS) ||
    hasScope(granted, GOOGLE_SCOPE_CONTACTS_READONLY)
  );
}
export function hasContactsWriteAccess(granted: string[]): boolean {
  return hasScope(granted, GOOGLE_SCOPE_CONTACTS);
}
