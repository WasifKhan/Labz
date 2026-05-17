// Façade — see ./gmail-surface.ts, ./calendar-surface.ts,
// ./drive-surface.ts, ./docs-surface.ts, ./people-surface.ts. Shared
// HTTP helpers live in ./_http.ts.
//
// External consumers continue to import from this path; the surface
// is identical (GmailClient, CalendarClient, DriveClient, DocsClient,
// ContactsClient, plus the Calendar/Drive/Docs/Contacts input/output
// shapes and the Drive MIME helpers).

export * from "./gmail-surface.js";
export * from "./calendar-surface.js";
export * from "./drive-surface.js";
export * from "./docs-surface.js";
export * from "./people-surface.js";
export type { SurfaceClientDeps } from "./_http.js";
