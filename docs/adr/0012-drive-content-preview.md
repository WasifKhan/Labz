# ADR-0012 — Drive content preview (images + PDF)

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Labeeb
- **Extends:** [ADR-0004](./0004-google-oauth-foundation.md) (Google read-only foundation), [ADR-0009](./0009-google-comprehensive-mutation.md) §1 (`drive` scope), [ADR-0011](./0011-llm-gmail-draft-suggest.md) (text-preview precedent)

## Context

[ADR-0011](./0011-llm-gmail-draft-suggest.md) introduced
`google.drive.file.preview`, a text-only Drive preview surface:
`text/*`, `application/json`, NDJSON, YAML, and Google Doc / Sheet
text-exports flow through `/api/google/drive/file/:id/preview`,
size-capped at 64 KB, never inlined in the audit log.

Binary content was intentionally deferred. The note in the ADR-0011
follow-up summary said: "Adding richer previews (image thumbnails,
PDF first-page) is a future ADR — content fetch for those types
crosses different privacy/risk surface area." This is that ADR.

The motivation is concrete: the new GoogleWorkspace / Focus Panel
shows file details for any Drive file Labeeb picks. For text files the
preview pane is rich and useful. For an image or PDF — typically the
most interesting files in a real Drive — the panel currently shows
metadata only with a "Open in Drive" link, which kicks Labeeb out of
Labz to view the actual content. That's the wrong shape: Labz is the
viewing surface, not a redirector.

The risk surface is real:
- **Content-Type confusion / XSS.** Naively serving bytes with the
  upstream's `Content-Type` lets an attacker host `text/html` or
  `image/svg+xml` (which can carry JS) in Labeeb's own Drive and have
  the Labz frontend execute it in the app's origin.
- **Size.** A 200 MB raw camera image streamed inline is a self-DoS.
- **Audit visibility.** Streaming endpoints can drift from audit-log
  discipline if bytes leak into the log channel.
- **Scope creep.** Authorising "content fetch" without bounds
  silently widens what `gmail.modify` did for Gmail attachments
  (ADR-0009 §2 + the attachment-stream surface).

This ADR authorises the narrowest surface that solves the product
problem.

## Decision

1. **One new action class.**

   | Action class                          | Risk  | Reversibility | Fresh approval | Scope   |
   |---------------------------------------|-------|---------------|----------------|---------|
   | `google.drive.file.content.stream`    | low   | reversible    | no             | `drive` |

   This action class authorises a single endpoint:
   `GET /api/google/drive/file/:id/content?disposition=inline|download`.

2. **Server is the source of truth for MIME and filename.** The route
   first re-reads the file's metadata via the existing `drive.file.read`
   path. The MIME type used to set `Content-Type` and the filename
   used in `Content-Disposition` come from that read — never from URL
   parameters or request headers. This mirrors the discipline
   already enforced on the Gmail attachment endpoint.

3. **Defanged Content-Type.** The response Content-Type is chosen by
   `pickServeMime()` (the same helper the Gmail attachment endpoint
   uses, in `apps/backend/src/routes/google.ts`). The allow-list:

   - Inline-rendered: `application/pdf`, `image/png`, `image/jpeg`,
     `image/gif`, `image/webp`, `text/plain`.
   - Download-only (keeps its MIME so the OS opens the right app):
     `application/zip`, Word `.docx`, Excel `.xlsx`, PowerPoint
     `.pptx`, plain `application/msword`, `text/csv`.
   - Everything else: downgraded to `application/octet-stream` and
     forced to `Content-Disposition: attachment`.

   `image/svg+xml`, `text/html`, and anything else with executable
   semantics is deliberately NOT in either list and falls through to
   octet-stream — i.e. there is no path that serves these inline with
   their original MIME.

4. **`X-Content-Type-Options: nosniff` is always set**, and a fresh
   `Cache-Control: private, max-age=0, must-revalidate` keeps the
   bytes from being cached by intermediate proxies.

5. **Hard size cap: 25 MB.** Files above the cap are refused with a
   typed 413 error envelope. Operators can still open the file in
   Drive directly via the existing `webViewLink`. The cap covers
   both the `?alt=media` raw-bytes path and the Google-Doc
   export-to-PDF path described in §6.

6. **Google-app exports use PDF.** When the source MIME is
   `application/vnd.google-apps.{document,spreadsheet,presentation}`,
   the server requests `?exportFormat=application/pdf` against Drive
   and serves the result with `Content-Type: application/pdf`. Slim
   text exports continue to use `/preview` (text only). PDF export
   gives the operator a faithful visual of the document.

7. **Audit-log discipline (mirrors ADR-0009 §5).** Each request
   appends one audit entry containing:
   - `fileId`, `mimeType` (upstream + served), `byteCount`,
     `filename` (sanitised), `via` (`alt-media` or `export-pdf`),
     `disposition` (`inline` / `attachment`).
   - **Never** the bytes, a hash of the bytes, or any other content
     derivative.

8. **No new browser dependency.** The frontend renders images via
   `<img>` and PDFs via `<iframe>` against the streamed URL. No
   `pdf.js`, no canvas rendering, no third-party viewer. The browser
   handles PDF rendering natively where supported; where not
   supported, the user sees a download prompt — same as if they
   visited the URL directly.

9. **No write side effects, ever.** The action class is read-only
   even at the surface-client level (`DriveClient.fetchContentBytes`
   issues only `GET` requests and refuses any non-2xx with the typed
   `OAuthUpstreamError`).

## Consequences

What this unblocks:
- Inline image and PDF previews in the Drive renderer of the Focus
  Panel.
- A clean precedent for any future "fetch bytes for preview" surface
  (e.g. Gmail-attachment inline preview, which already follows the
  same plumbing).

What this does **not** unblock:
- Editing or annotating PDFs.
- Image transforms / thumbnailing on the server. The server forwards
  bytes; it does not parse, transcode, or generate derivatives.
- Streaming partial ranges (`Range` requests). Files are served
  whole-or-not.
- Service-account or impersonation reads. Same `drive` scope on
  the same connected Google account.

Docs updated alongside this ADR:
- `docs/integrations/google.md` §5 (new action-class row).
- `docs/risk-model/action-risk-classification.md` (new row,
  classified low / no fresh approval).
- `apps/backend/CLAUDE.md` is not changed — the §2 LLM-consumer rule
  is unaffected; the new endpoint is a pure read against Drive.

## Alternatives considered

- **Render PDF first-page server-side.** Would require a heavy
  binding (`pdf2img`, `mutool`, etc.) plus the operational story for
  keeping it patched. Rejected: the browser already renders PDFs;
  doing it server-side adds attack surface for no user-visible win.
- **Embed `pdf.js` on the frontend.** Same trade — a frontend
  library to keep current — plus an `apps/frontend/CLAUDE.md` ADR
  for a new dependency. Rejected for symmetry with the
  no-new-dependency rule.
- **Trust upstream Content-Type.** Rejected; `image/svg+xml` is a
  trivial XSS vector hosted on a file Labeeb controls.
- **Authorise via the existing `google.drive.file.preview`.** That
  class is explicitly text-only in ADR-0011; conflating the two
  hides the additional risk surface (binary streaming + defanged
  MIME). Rejected; a separate action class is the right shape.
- **Stream via the `webViewLink` redirect.** The browser would need
  to round-trip through Google's auth — and that path uses cookies
  Labz cannot supply. Rejected.

## Open follow-ups

- **`Range` request support.** Useful for PDFs larger than the cap
  if the operator just wants the first page. Out of scope here;
  needs a thoughtful protocol design (we'd still cap server-side).
- **Image EXIF stripping.** A future privacy-hardening pass could
  strip GPS / device metadata before serving image bytes. The
  current authorization is "show what's in Drive verbatim".
- **Per-file revocation.** A `noPreview` flag on a Drive file would
  let Labeeb opt specific files out of any backend preview. Today
  the only revocation is "remove the file from Drive".
