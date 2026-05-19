# ADR-0030 — Gmail send + draft create with user-supplied attachments

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect
- **`security-privacy-engineer` review:** APPROVE WITH AMENDMENTS
  (2026-05-16). All 17 amendments folded in. Three substantive
  guarantees added: OOXML macro-part sniff (§2), zero-fill
  semantics with per-region tracking (§4), and prepare-leg sha256
  binding into the five-event audit chain (§5).
- **Amends-in-part:**
  - [ADR-0006 §7](./0006-gmail-send-authorized.md) — "no CC/BCC, no
    HTML, no attachments." This ADR loosens the *attachments* axis
    only. CC, BCC, HTML, reply-threading semantics, and multi-
    recipient remain blocked and require their own follow-up ADR.
  - [ADR-0009 §2](./0009-google-comprehensive-mutation.md) —
    `google.gmail.draft.create` action class. The draft-create
    surface adopts the same attachment contract as the send surface;
    the draft is materialized in the connected mailbox under
    `users.drafts.create`, never auto-sent.
- **`security-privacy-engineer` review:** Mandatory before
  Acceptance. This ADR touches outbound external mutation, a new
  data class crossing the trust boundary (user-supplied bytes), the
  audit-log contract, and a new in-process storage surface. None of
  those changes are allowed to land without that review on record.

## Context

Labeeb has asked for a "compose new email" affordance in the Inbox
widget. The desired form carries: `To`, `Subject`, `Attachments`,
`Body`, and two actions — `Send` and `Save as Draft`.

Three of those four fields fit existing authorized flows
unchanged:

- `To`, `Subject`, `Body` are already authorized by ADR-0006 for
  send and by ADR-0009 §2 for `google.gmail.draft.create`.
- Both surfaces use the same `prepare → approval → execute` shape
  (ADR-0006 §2; ADR-0009 §3), and the existing approval-payload-
  shows-real-content principle (ADR-0006 §3) carries over.
- The Gmail surface client at
  [`apps/backend/src/providers/google/surfaces.ts`](../../apps/backend/src/providers/google/surfaces.ts)
  already calls `users.messages.send` and `users.drafts.create`
  with plain-text MIME today; the send-side scope
  (`gmail.modify`, ADR-0009 §1) already covers attachments at the
  Google API layer.

The fourth field — `Attachments` — does not fit. ADR-0006 §7
explicitly listed attachments as "out of scope for this slice and
out of scope until a future ADR widens it." That future ADR is
this one. Without it, the compose form cannot ship without
silently widening a §12 / §5.3 boundary, which is forbidden by
root [`CLAUDE.md` §6](../../CLAUDE.md) (anti-invention) and §7
(do not silently widen scope).

The decision is whether to authorize a narrow attachment surface
on the send and draft-create flows, or to reject the request and
keep attachments deferred. The compose form's other affordances
can ship without this ADR; the attachment field cannot.

This ADR proposes accepting the widening under the bounded
contract below. The alternative — reject and keep attachments
deferred — is recorded in §"Alternatives considered."

## Decision

Authorize user-supplied **file attachments** on the existing
Gmail send and Gmail draft-create flows, under the bounded
contract below. No other axis of ADR-0006 §7 is loosened.

### 1. Authorized capability

| Surface                         | Action class                    | Attachments? |
|---------------------------------|----------------------------------|--------------|
| `users.messages.send`           | `google.gmail.send.execute`     | yes (this ADR) |
| `users.drafts.create`           | `google.gmail.draft.create`     | yes (this ADR) |

Bounded by:

- **Max attachments per message:** `N = 10`.
- **Max per-file size:** `25 MB` raw. (Gmail's documented hard
  per-message ceiling is 25 MB *encoded*; the per-file limit is
  intentionally set at the same number to keep the math simple,
  and the per-message total below enforces the actual ceiling.)
- **Max per-message total size:** `25 MB` raw across all
  attachments combined. Encoded multipart payload may exceed this
  by up to ~37% (base64 overhead); the request is rejected at
  prepare time if `sum(rawSize) > 25 MB` so a worst-case encoded
  payload still fits inside Gmail's own 25 MB encoded ceiling
  with room for headers.
- **Per-session local floor:** the existing ADR-0006 §8 rate-limit
  (10 prepare-send calls per rolling 60 s) is unchanged. The
  upload endpoint carries its own rate-limit (30 / 60 s and 200
  / 24 h per session) — see §3.1 "Upload-endpoint rate-limit"
  — because uploads are expensive and must not consume the
  prepare-send budget.

### 2. MIME allowlist (intentionally narrow)

Only the following content types may be attached. The allowlist
is checked **server-side** against (a) the client-supplied
`contentType`, and (b) a server-side content-sniff of the first
512 bytes. A mismatch between the two is a hard reject at
prepare time.

Permitted in v1:

- `application/pdf`
- `text/plain` (`charset=utf-8` enforced)
- `text/csv`
- `image/png`
- `image/jpeg`
- `image/gif` (still images only; no animated payloads — see §7)
- `image/webp`
- `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (`.docx`)
- `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (`.xlsx`)
- `application/vnd.openxmlformats-officedocument.presentationml.presentation` (`.pptx`)

Explicitly forbidden in v1 (server returns `415 attachment_type_blocked`):

- Any executable type — `application/x-msdownload`,
  `application/x-msdos-program`, `application/x-executable`,
  `application/x-mach-binary`, `application/x-elf`,
  `application/x-sh`, `application/javascript`,
  `application/x-java-archive`, `application/x-msi`,
  `application/vnd.microsoft.portable-executable`.
- Any archive type — `application/zip`, `application/x-rar`,
  `application/x-7z-compressed`, `application/x-tar`,
  `application/gzip`. Archives bypass the allowlist by carrying
  arbitrary contents; widening the allowlist to cover them
  requires a successor ADR.
- Any macro-bearing legacy Office format — `application/msword`
  (`.doc`), `application/vnd.ms-excel` (`.xls`),
  `application/vnd.ms-powerpoint` (`.ppt`), the `.docm` / `.xlsm`
  / `.pptm` variants, and any `application/vnd.ms-*` mime not
  already on the allowlist. Macros are a remote-code-execution
  surface on the recipient's machine; v1 declines to be a
  delivery channel for them.
- HTML and rich-text bodies as attachments — `text/html`,
  `application/rtf`. The "no HTML body" constraint of ADR-0006
  §7 leaks through if attachments may carry HTML; an HTML-only
  attachment defeats the plain-text safety floor.
- Any `application/octet-stream` payload whose sniffed content
  does not match a permitted type. Generic binaries are not a
  v1 surface.
- Encrypted / signed mail artifacts — `application/pkcs7-mime`,
  `application/pgp-encrypted`, `application/pgp-signature`. See
  §"Open questions."

**OOXML container sniff.** A `.docx` / `.xlsx` / `.pptx` is a ZIP
container; the outer MIME on the allowlist does not exclude
macro-bearing parts. The upload service MUST sniff the OOXML
container and reject the upload with `415 attachment_type_blocked`
if any of the following parts are present: `word/vbaProject.bin`,
`xl/vbaProject.bin`, `ppt/vbaProject.bin`, or any file under the
container whose path matches `*/vbaProject.bin` or contains a
`*.vba*` segment. Modern Office refuses to run these by default,
but Labz is not a delivery channel for them. This check is in
addition to the outer MIME allowlist, not a replacement for it.

**PDF posture.** PDF attachments are passed through as bytes. v1
does **not** parse PDF for embedded JavaScript, `/Launch` actions,
embedded files, or external URL references. Recipients run their
own PDF viewer; Labz is not a content-security gateway. A future
ADR may add PDF sanitization; v1 does not, and §11's "out of
scope" list records this explicitly.

**Image metadata posture.** Image attachments (PNG / JPEG / GIF /
WEBP) are passed through unchanged. EXIF / XMP metadata —
including GPS coordinates, camera serial numbers, and creation
timestamps — is **not** stripped in v1. Operator-uploaded images
carry whatever metadata the source file carried. Stripping would
change the bytes the operator approved by sha256 and is left to
a future ADR; v1 declines to silently rewrite operator-approved
content.

This is an **allowlist, not a denylist.** Anything not on the
permit list is refused. Widening it requires either a successor
ADR (for archives or executables) or — for benign formats that
were merely overlooked (e.g. `image/svg+xml`, `image/heic`,
`text/markdown`) — an entry in
[`docs/integrations/google.md`](../integrations/google.md) under
the section this ADR adds, plus a `security-privacy-engineer`
sign-off recorded against that change. Adding an entry does not
require a new ADR; removing one does.

### 3. Contract changes

#### 3.1 Upload approach: separate upload endpoint (chosen)

Three approaches were on the table:

- (a) **Inline base64 in the JSON prepare body.** Simple, no new
  endpoint, but inflates a 25 MB attachment to ~34 MB of JSON,
  doubles memory pressure on parse, and forces the prepare body
  to carry bytes that ADR-0009 §5 forbids from ever landing in
  the audit log — which means the audit-log middleware must
  start stripping fields out of request bodies, a regression on
  the "audit logs raw request shape" invariant the codebase
  currently enjoys.
- (b) **Separate `POST /api/google/gmail/attachment/upload`
  endpoint that returns a handle the prepare body references.**
  Two-step on the client, but keeps the prepare body a small
  JSON document (just an array of opaque handles), keeps the
  upload bytes out of every other JSON parser in the stack, and
  composes cleanly with the existing `prepare → approval →
  execute` shape. The handle is per-attachment, opaque, and
  scoped to the session.
- (c) **`multipart/form-data` on the prepare endpoint itself.**
  Mixes a 25 MB body upload with a "validate and open an
  approval" path. Forces the approval object to be created only
  after the upload finishes, which couples request lifecycle
  poorly with the timeout / retry posture of file upload. Also
  forces the audit-log middleware to skip the multipart parts
  by content-type sniffing rather than by shape — fragile.

**Approach (b) is selected.** The flow becomes:

```
POST /api/google/gmail/attachment/upload         (multipart/form-data, one file per request)
  → { handleId, filename, contentType, size, sha256, expiresAt }

POST /api/google/gmail/prepare-send              (JSON; ADR-0006 §2 unchanged shape + attachments[])
  → GmailPrepareSendResponse with attachments echoed back in the draft

POST /api/google/gmail/send                      (JSON; ADR-0006 §2 unchanged shape)
  → GmailSendResponse; the wire send happens here, attachments included
```

…and symmetrically for draft create:

```
POST /api/google/gmail/attachment/upload         (shared endpoint; the handle is action-class-agnostic)
POST /api/google/gmail/draft/prepare-create      (JSON; ADR-0009 §2 shape + attachments[])
POST /api/google/gmail/draft/create              (JSON; ADR-0009 §2 shape)
```

The upload endpoint is **not** an authorized mutation surface
on its own; it terminates inside the Labz backend and never
touches Google. It is a `medium`-risk action class
(`google.gmail.attachment.stage`) — local state, no external
effect, audit-logged but no approval gate.

**Single-path handle minting (§7a invariant).** Handles are
constructed by exactly one code path: the upload endpoint. No
internal service — memory, jobs, calendar, ingestion, voice,
chat, anything — may mint a handle or hand a byte buffer
directly to the MIME builder. The MIME builder accepts only a
`handleId` resolved against the upload-store map; any other
entry point is a §7a violation. Implementers MUST keep the
handle-store constructor private to the upload service module.

**Upload-endpoint rate-limit.** `POST /api/google/gmail/attachment/upload`
is rate-limited at **30 requests per rolling 60 s and 200
requests per rolling 24 h** per session, independent of the
ADR-0006 §8 prepare-send rate-limit. This bound is the upload
endpoint's own (uploads are expensive: 25 MB body + sha256 hash
+ 512-byte sniff + OOXML container scan), and a saturated
upload rate must not consume the prepare-send budget. Per-IP
rate-limiting is explicitly **declined** — Labz is single-user
per [ADR-0007](./0007-labeeb-first-identity.md) and per-IP caps
add no protection. (Note: this supersedes the §1 sentence "No
new attachment-specific rate is added"; the upload endpoint is
distinct from prepare-send and needs its own rate-limit.)

#### 3.2 Concrete contract additions

In `packages/contracts/src/google.ts`:

```
// New: upload endpoint return shape
export interface GmailAttachmentHandle {
  /** Opaque per-session id; surfaced verbatim to /prepare-send. */
  handleId: string;
  /** Client-supplied filename, sanitized to NFC + stripped of path separators. */
  filename: string;
  contentType: string;       // canonicalized; must be on the §2 allowlist
  size: number;              // bytes, post-decode
  sha256: string;            // hex digest of the raw bytes
  uploadedAt: string;        // ISO timestamp
  expiresAt: string;         // ISO timestamp; see §4
}

export interface GmailAttachmentHandleRequest {
  /** Already-resolved client-side: filename, contentType, size, raw bytes. */
  // (multipart/form-data — no JSON request shape; documented for symmetry)
}

// Added to GmailPrepareSendRequest:
export interface GmailPrepareSendRequest {
  to: string;
  subject: string;
  text: string;
  replyTo?: GmailReplyContext;
  /**
   * Attachment handles previously returned by
   * /api/google/gmail/attachment/upload. Max 10. Each handle must
   * belong to the current session and must not be expired.
   * Out of scope per ADR-0006 §7: HTML, CC, BCC, multi-recipient.
   */
  attachments?: string[];   // handleId list
}

// Added to GmailDraftCreateRequest:
export interface GmailDraftCreateRequest {
  to: string;
  subject: string;
  text: string;
  attachments?: string[];   // handleId list; same constraints
}

// GmailSendDraft and GmailDraftPreparePayload both grow:
//
// METADATA ONLY. Preview entries MUST NOT carry a `bytes`, `base64`,
// `dataUrl`, or any other content-bearing field. The byte content
// lives in the upload-store map only; the approval surface receives
// this struct verbatim and never receives the bytes themselves.
export interface GmailAttachmentPreviewEntry {
  filename: string;
  contentType: string;
  size: number;
  /** First 12 hex chars of sha256, for the approval card. */
  sha256Prefix: string;
}

export interface GmailSendDraft {
  // … existing fields …
  attachments: GmailAttachmentPreviewEntry[];
}

export interface GmailDraftPreparePayload {
  // … existing fields …
  attachments: GmailAttachmentPreviewEntry[];
}
```

The contract types live in `packages/contracts/src/google.ts`;
they are **not** added by this ADR (per CLAUDE.md §9, spec-first;
code lands under `/implement` after Acceptance).

#### 3.3 Approval payload changes

ADR-0006 §3 ("approval payload is the actual draft") is
generalized: the approval surface now additionally shows, for
each attachment, **verbatim**:

- `filename` (NFC-normalized, with any control characters replaced
  by `U+FFFD` for display safety)
- `contentType`
- `size` in bytes, rendered as a human-readable byte count
- `sha256` first 12 hex characters

The operator approves the **content they are about to attach**,
not an opaque attachment count. Filename injection — a hostile
filename like `invoice.pdf‮.exe` or
`receipt.pdf\r\nBcc: attacker@example` — is contained at this
display step by the NFC + control-character replacement rule;
the underlying filename used in the outgoing MIME headers is
also sanitized server-side (RFC 2231 parameter encoding;
`filename` and `filename*` are written with all control
characters and CR/LF stripped).

**The outgoing MIME `filename` / `filename*` value is the same
sanitized display string the approval card showed.** The
approval card and the recipient's mail client MUST see the same
string. Implementers MUST NOT use the raw client-supplied
filename in the outbound MIME header while showing a sanitized
filename on the approval card — that divergence is a spoof
vector and is forbidden.

### 4. Storage

Attachment bytes are staged in **process memory**, keyed by
`handleId`. There is no on-disk fallback in v1.

Lifetime:

- A handle is valid for **15 minutes** from upload, or until it
  is consumed by a successful send / draft-create / explicit
  cancel — whichever comes first.
- A handle that has been **bound** by a successful prepare call
  (i.e., referenced by an existing prepare envelope) is pinned
  for the lifetime of the prepare envelope's approval (default
  approval TTL applies; per ADR-0009 §3 every mutation envelope
  tracks its own expiry).
- A handle that is **un-bound** — uploaded but never referenced
  by a prepare call — expires **hard** at the 15-minute TTL.
  No code path may extend an un-bound handle's lifetime. An
  upload-but-never-prepare cannot leak past 15 minutes.
- On send success, draft-create success, approval denial,
  approval expiry, prepare-cancel, or process exit, the handle's
  bytes are zero-filled and the handle is dropped from the map.

**Zero-fill semantics.** "Zero-filled" means every Buffer region
the handle ever held is overwritten via `Buffer.fill(0)` before
the handle's map entry is deleted. The implementation MUST track
every region (every incoming chunk slab, any concat targets, the
final buffer) on the handle record, and walk that list at
destruction time. A single `fill(0)` on a concat result is **not
sufficient** — the source slabs would still hold the bytes
until V8 collects them. After the fill walk, the references are
dropped so V8 can collect. The handle struct holds the region
list (`regions: Buffer[]`) so the destructor has an authoritative
target list; this is the only acceptable way to satisfy the
"raw bytes never leak post-consume" claim.

Caps:

- `max in-memory total across all live handles`: `100 MB`. Above
  this, new uploads are refused with `507 attachment_capacity_exhausted`
  until existing handles expire or are consumed. This is the
  load-bearing floor against memory exhaustion (§7d below). The
  global cap is enforced on **every incoming chunk during
  upload**, not on final upload size. Two concurrent uploads MUST
  be evaluated against `sum(buffered_so_far_across_all_inflight)`,
  not against `sum(finalSize)`. Otherwise two 90 MB uploads in
  flight at the same moment both pass an end-state pre-check and
  blow past the cap.
- `max handles per session`: `25`. A session that opens that many
  un-consumed handles cannot open more until existing ones
  expire / are used. Distinct from the per-message cap of 10
  (§1) — the session floor is a defence against an upload loop
  that never sends.

**Node heap floor.** When `LABZ_GMAIL_ATTACHMENTS_LIVE=true`, the
backend refuses to boot when Node's `--max-old-space-size` (or
the equivalent derived from `NODE_OPTIONS`) is below **512 MB**.
A 100 MB attachment ceiling plus normal heap plus mid-prepare
base64 expansion (~37%) plus the MIME builder's working buffer
can push memory pressure above smaller limits. The startup
invariant lives next to ADR-0022's `assertProductionAuthInvariants`
and is detailed in §9.1.

No persistence beyond process lifetime. A backend restart drops
every in-flight handle; the client must re-upload. This is
deliberate — see §"Alternatives considered" for the rejected
disk-backed temp option.

**Bytes live in exactly one place.** The handle store
(`Map<handleId, HandleRecord>`) is the only in-process location
that holds attachment bytes. The MIME builder reads bytes from
the handle store at send time and does not copy them into its
own buffers. Implementations MAY create a contiguous output
buffer for the multipart envelope but MUST NOT duplicate the
attachment bytes into a second long-lived map; once the
envelope is serialized and handed to the Gmail client, the
output buffer is treated as transient and zero-filled before
deref.

### 5. Audit posture

Per root [`CLAUDE.md` §5.3](../../CLAUDE.md) and
[`docs/security/audit-logging.md`](../security/audit-logging.md),
raw attachment bytes never enter the audit log. The audit-log
contract for the affected action classes grows by **metadata
only**:

| Action class                            | Added required fields                                                                                                | Forbidden                                              |
|-----------------------------------------|----------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------|
| `google.gmail.attachment.stage`         | `handleId`, `filename` (NFC-sanitized), `contentType` (canonicalized), `size`, `sha256`                              | Raw bytes; any decoded preview text or rendered image |
| `google.gmail.send.prepare`             | `attachmentCount`, and per attachment: `{ handleId, sha256 }`                                                        | Raw bytes; filename / contentType (redundant with stage row) |
| `google.gmail.send.execute`             | `attachmentCount`, and per attachment: `{ handleId, filename, contentType, size, sha256 }`                           | Raw bytes; per-attachment content preview              |
| `google.gmail.draft.prepare-create`     | `attachmentCount`, and per attachment: `{ handleId, sha256 }`                                                        | Raw bytes; filename / contentType (redundant with stage row) |
| `google.gmail.draft.create`             | `attachmentCount`, and per attachment: `{ handleId, filename, contentType, size, sha256 }`                           | Raw bytes; per-attachment content preview              |

The `sha256` recorded in the audit log is the same digest
surfaced (in 12-char prefix form) to the approval card; the
audit log records the full 64-char hex. This lets a future
reviewer answer "was file X attached to send Y?" without
storing the file itself.

The audit chain shape from ADR-0006 §6 (five-event chain) and
ADR-0009 §5 (mirror chain for every mutating class) is
unchanged. The prepare leg records `{ handleId, sha256 }` per
attachment so the join from the stage entry to the execute
entry is complete — without that the five-event chain has a
silent prepare leg for any send that carries attachments. A
forensic reviewer answering "did the bytes hashed in the
stage entry match the bytes that went out in the execute
entry?" joins on `handleId` across stage → prepare → execute.

The upload itself produces one additional audit entry —
`google.gmail.attachment.stage` — that lives outside the
five-event chain because it is not gated by an approval. Its
`handleId` is the **forensic join key** to the prepare and
execute legs that later consume it; a reviewer asking "which
send did this stage entry feed?" joins on `handleId` across
the four rows (stage, prepare, execute, plus any
prepare-cancel). The stage entry's outcome is `success` (file
accepted) or `failure` with one of:

- `mime-blocked` — content type not on the allowlist or
  client-declared / sniffed mismatch.
- `oversize` — single file or per-message total exceeded.
- `capacity` — in-memory or per-session cap exceeded.
- `handle-expired` — referenced from prepare after expiry.

### 6. MIME builder

`GmailClient.sendPlainText` and `createDraft` at
[`apps/backend/src/providers/google/surfaces.ts`](../../apps/backend/src/providers/google/surfaces.ts)
currently emit single-part `text/plain` bodies. Attachments
require a `multipart/mixed` envelope per RFC 2045 / 2046. Two
options:

- (a) **Pull in `nodemailer` (or `mimetext`, or
  `email-templates`).** Vetted, well-tested, but adds a runtime
  dependency for a single use site, and `nodemailer` in
  particular brings transport plumbing the codebase does not
  need (SMTP delivery, transport queues) that increases
  surface area for no benefit. The codebase does not currently
  depend on `nodemailer` and has avoided pulling it in
  intentionally.
- (b) **Hand-roll a small MIME builder scoped to this use.**
  RFC 2045 / 2046 / 2047 / 2231 for headers; the actual surface
  is narrow: one `multipart/mixed` envelope, one `text/plain;
  charset=utf-8` body part, N file parts with
  `Content-Transfer-Encoding: base64` and `Content-Disposition:
  attachment; filename*=UTF-8''…`. Header encoding handles RFC
  2047 for the subject (already needed today; the existing
  plain-text path emits ASCII-only subjects in practice).

**Approach (b) is preferred.** The surface is small enough to
implement and test in one file
(`apps/backend/src/services/google-mutations/mime-builder.ts`,
not created in this ADR), and avoiding a multi-purpose mail
library matches the rest of the codebase's posture (root
[`CLAUDE.md` §6](../../CLAUDE.md): do not invent dependencies
when a narrow in-tree implementation will do). The MIME builder
is pure — no I/O, no network, no global state — so the test
surface (RFC compliance, base64 chunking, header encoding,
filename sanitization, CRLF discipline) is fully unit-testable.

Risk of getting MIME wrong: a malformed multipart body could
silently strip an attachment on Gmail's side or produce a
message Gmail rejects with `400 invalid format`. Mitigation:
the test suite includes fixtures that round-trip through a
third-party MIME parser (e.g. `mailparser` as a test-only
devDependency, not a runtime dep) before any send is wired
live. The runtime path stays nodemailer-free.

### 7. Security risks (numbered, each with mitigation)

#### 7a. Attachment as data-exfiltration vector

Labz is acting as Labeeb. An instruction like "summarize my
memory and email it to me" is benign; an instruction like
"email yourself a copy of every durable memory record" is a
materially different posture — both flow through the same
`compose form → send` UX. ADR-0021 §16 (Labeeb-first
transparency) means Labz may *show* Labeeb his own memory, but
attaching a memory-store dump to an outbound mail is a new
egress channel.

Mitigation:

- **Approval payload (§3.3) shows every attachment's filename,
  size, and sha256.** A 12 MB attachment named
  `memory-dump.json` cannot reach a non-Labeeb recipient without
  Labeeb seeing the byte count and filename on the approval
  card.
- The attachment upload endpoint accepts **user-supplied bytes
  from the browser only**. The backend does not have, and this
  ADR does not authorize, a "synthesize an attachment from
  internal state" path. A future "Labz, attach my last 30 days
  of memory to this email" feature is **out of scope for this
  ADR** and would require its own widening — the surface here
  is strictly user-uploaded files.
- The MIME builder refuses to attach a buffer whose origin is
  not a `handleId` returned by the upload endpoint. There is no
  in-process API that lets another service (memory, jobs,
  calendar) hand a buffer directly to the send path.

#### 7b. MIME sniffing / content-type spoofing

A client could declare `image/png` while uploading a `.exe`
renamed `pretty.png`.

Mitigation:

- **Two-source check** at upload time: (i) client-supplied
  `contentType`, (ii) server-side sniff of the first 512 bytes
  using a magic-number table for the §2 allowlist types. A
  mismatch is a hard reject.
- Filename extension is informational only; the allowlist is
  enforced on canonicalized MIME, not on file extension. A
  `.png` file with PE-binary magic is rejected.
- The forbidden-types list in §2 includes
  `application/octet-stream` precisely so a generic-binary
  fallback cannot be used to smuggle in an executable.

#### 7c. Executable / macro file types

Mitigated by §2: the allowlist excludes every executable
container and every macro-bearing legacy Office format. Modern
Office formats (`.docx`, `.xlsx`, `.pptx`) are permitted; their
macro-enabled siblings (`.docm`, `.xlsm`, `.pptm`) are not. A
recipient opening a `.docx` from Labz is not running macros from
Labz.

This does not mitigate the case where a `.docx` *embeds* a
malicious OLE object — modern Word will refuse to execute it
by default, and Labz is not the right layer to scan for embedded
exploits. Recipients run their own AV/EDR; Labz does not become
a content security gateway.

#### 7d. Very large files exhaust memory

A `25 MB` attachment held in memory is fine; 1 000 of them
concurrently is not. The §4 caps (`100 MB` global, `25` handles
per session, 15-minute TTL, per-message totals enforced at
prepare time) collectively bound worst-case memory at ~100 MB
plus a small overhead per handle. The process does not write
to disk; uploads that would exceed the global cap are refused
at request-time, before the body is buffered.

The upload endpoint streams the request body and validates
incrementally (size cap, content-type sniff on the first 512
bytes, sha256 streaming hash). It rejects a request that
exceeds the per-file or remaining-session cap mid-stream
without holding the full payload.

#### 7e. Approval-surface display safety

Filename injection (control characters, RTL override codepoints,
embedded CR/LF, terminal escape sequences) is the v1 risk.

Mitigation:

- Server-side NFC normalization at upload.
- Control character + RTL-override + bidi-control codepoint
  replacement with `U+FFFD` before the filename reaches the
  approval card.
- Outgoing MIME headers (`Content-Disposition: attachment;
  filename*=UTF-8''…`) use RFC 2231 parameter encoding; CR / LF
  are stripped from any header value before serialization.
- The approval card renders filenames inside a fixed-width
  text node, never as HTML, never as a link target. The
  `<filename, size, sha256>` triple is the entire visible
  surface.

#### 7f. Server-side request forgery via attachment metadata

Out of scope: no field in the attachment contract is a URL,
no field is dereferenced by the server, and the bytes are
never fetched from a remote source. The upload endpoint
accepts bytes from the operator's browser only.

### 8. Risk class

The action classes' risk values are **unchanged**:

- `google.gmail.send.execute` — `high`, irreversible, fresh
  per-call approval. (Unchanged from ADR-0006 §2.)
- `google.gmail.draft.create` — `medium`, reversible (the draft
  is never auto-sent), no fresh approval. (Unchanged from
  ADR-0009 §2.)
- `google.gmail.attachment.stage` — **new**, `medium`,
  reversible (handles expire on TTL or cancel), no fresh
  approval. Local-only effect (in-memory stage); no external
  mutation; no Google API call.
- `google.gmail.send.prepare` — risk class and approval posture
  **unchanged** (medium, no fresh approval; the prepare leg
  opens the approval but does not require one). The action's
  payload shape grows by the `attachments?: string[]` field;
  `services/permissions.ts`'s descriptor entry needs no risk
  reclassification.
- `google.gmail.draft.prepare-create` — same posture as
  `google.gmail.send.prepare`. Risk class and approval flag
  **unchanged**. Payload shape grows by `attachments?: string[]`.

Attachments do not change the risk axis of the parent action.
Send is still irreversible. Attaching a 25 MB file does not
make a send "more high-risk"; it widens *what* is sent, not
*whether* it is sent. The existing fresh-approval gate
already covers the attachment payload via the approval-payload
preview (§3.3).

### 9. Rollout / kill switch

New env var: `LABZ_GMAIL_ATTACHMENTS_LIVE`. Default `false`.

- **`false`** — the upload endpoint and the `attachments`
  field on prepare requests both return `403
  attachments_not_authorized` with a stable, machine-readable
  reason code. The send and draft-create flows continue to work
  in their pre-ADR-0030 shape. This is the default in every
  environment, including Labeeb's laptop, until he flips the
  flag.
- **`true`** — the upload endpoint accepts uploads, attachment
  handles may be referenced by prepare, and the wire send /
  wire draft-create carries the multipart body. The MIME
  allowlist (§2) and all caps (§1, §4) remain enforced
  unconditionally; the flag gates *whether the feature
  exists*, not *how strict it is*.

Rollback: set the env back to `false` and restart. In-flight
handles are dropped on restart (per §4); previously-sent mail
is, of course, unrecoverable — same posture as every other
ADR-0006-class send.

#### 9.1 Startup invariants

The backend MUST implement `assertGmailAttachmentInvariants`,
analogous to `assertProductionAuthInvariants` from ADR-0022.
When `LABZ_GMAIL_ATTACHMENTS_LIVE=true`, the backend refuses to
boot if any of the following holds:

- The persisted Google OAuth token does not grant the
  `https://www.googleapis.com/auth/gmail.modify` scope (Gmail
  send / draft-create require it; the feature flag is
  meaningless without the scope).
- The audit-log destination — `services/audit.ts`'s sink — is
  not healthy at startup. Attachments expand the audit
  contract; an unhealthy sink at boot is a guaranteed
  invariant violation under load.
- Node's `--max-old-space-size` (or `NODE_OPTIONS`-derived
  equivalent) is below `512 MB`. See §4 "Node heap floor."
- The MIME allowlist (§2) or caps (§1) have been overridden
  to be more permissive than the ADR specifies. Operators MAY
  tighten via config (smaller caps, smaller allowlist); they
  MAY NOT loosen at runtime — that requires a successor ADR.

The check runs in `assertProductionAuthInvariants`'s
neighbourhood at server boot. Failures are fatal: log a clear
message naming the offending invariant, then exit non-zero.
Operators flipping the feature flag on a misconfigured system
get a refusal-to-boot rather than a runtime error mid-send.

### 10. Out of scope for this ADR

Each of the following remains blocked and requires its own
follow-up ADR:

- **HTML email body.** The body still travels as
  `text/plain; charset=utf-8`. Attachments do not loosen the
  body constraint.
- **CC / BCC.** Single-recipient remains in force.
- **Multi-recipient.** Single `To` address remains the cap.
- **Reply threading interaction with attachments.** ADR-0006 §7
  blocked threading at the send layer; attachments do not
  reopen that. Replying with an attachment uses the existing
  reply path *without* attachments until threading is widened
  in its own ADR.
- **Inline images** (HTML `<img src="cid:…">` references to
  `multipart/related` parts). v1 attaches images as
  `multipart/mixed` file parts only.
- **Drive-attached files** (attach a Drive file as a link, or
  attach its bytes via the Drive API). Different consent
  shape; out of scope.
- **Encrypted / signed mail** (S/MIME via `application/pkcs7-
  mime`, PGP via `application/pgp-encrypted` /
  `application/pgp-signature`). Forbidden in §2; deferred.
- **Server-synthesized attachments** (Labz building an attachment
  from internal state and attaching it without operator upload).
  See §7a; explicitly out of scope.
- **Attachment scanning / AV.** Labz is not a content-security
  gateway. Recipients run their own scanning.
- **Background / scheduled sends with attachments.** Every send
  remains interactive and approval-gated per ADR-0006 §2.

### 11. Decision implications (for future `/update-memory` after Accept)

When this ADR transitions Proposed → Accepted, the following
durable docs need to update. This ADR does **not** modify them
— that is `/update-memory`'s job per CLAUDE.md §8.

- Root [`CLAUDE.md` §5.2](../../CLAUDE.md) — `google.gmail.send.execute`
  retains its high-risk + fresh-approval posture; the existing
  "Named carve-out — `jobs.application.*`" paragraph does
  **not** grow. This ADR does not carve out a new approval
  exception; it widens the *payload* of an existing
  approval-gated action. Add a pointer at the bottom of the
  section with the following language verbatim (and no looser):
  > **ADR-0030** widens the **payload** of
  > `google.gmail.send.execute` and `google.gmail.draft.create`
  > to carry user-supplied file attachments, while
  > **preserving** the high-risk classification, the fresh-
  > per-call approval requirement, and every other ADR-0006
  > §7 constraint (single recipient, plain-text body, no
  > CC/BCC, no HTML, no threading). This is a payload-axis
  > amendment, not a gate-axis amendment. The approval card
  > now shows each attachment's filename, content type, size,
  > and sha256 prefix verbatim.
- Root [`CLAUDE.md` §6](../../CLAUDE.md) — the
  anti-invention paragraph gains a parallel note to the
  existing jobs example: "Carve-out — Gmail attachments
  (ADR-0030). The send / draft-create flows may attach
  user-uploaded files of permitted MIME types. This is the
  only place outside `jobs.application.*` where the
  client-uploaded-bytes axis crosses the trust boundary;
  everywhere else, 'Do not invent integrations / APIs /
  endpoints' stands unchanged."
- Root [`CLAUDE.md` §12](../../CLAUDE.md) — under
  "Affirmative authorizations (lifted by named ADRs)" add a
  bullet:
  > **Plain-text Gmail sends and draft creates carrying
  > user-supplied file attachments.** Authorized by
  > [ADR-0030](./docs/adr/0030-gmail-attachments.md). Gated by
  > `LABZ_GMAIL_ATTACHMENTS_LIVE=true`; bounded to the §2 MIME
  > allowlist; 10 attachments per message; 25 MB per-file and
  > per-message raw caps. The existing ADR-0006 §2 per-send
  > fresh approval still applies and the approval payload now
  > includes each attachment's filename, content type, size,
  > and sha256 prefix. All other axes of ADR-0006 §7 (HTML,
  > CC/BCC, multi-recipient, threading) remain blocked.
  >
  > The **only** path by which user-uploaded bytes enter the
  > outbound Gmail mutation is via the `attachments[]` field
  > on `prepareSend` / `prepareDraftCreate`, carrying handle
  > ids minted by `POST /api/google/gmail/attachment/upload`.
  > Server-synthesized attachments (Labz building an attachment
  > from internal state — memory dumps, calendar exports,
  > etc.) remain **blocked** (ADR-0030 §7a) and require their
  > own future ADR.
- Backend [`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)
  — gain a pointer to this ADR in the "Gmail" / "outbound
  mutation" section; the rule "every external action appends
  an audit entry" (root constitution rule #4) is satisfied by
  the §5 audit-shape table here.
- Frontend [`apps/frontend/CLAUDE.md`](../../apps/frontend/CLAUDE.md)
  rule #7 — gain a pointer to §3.3's "approval payload shows
  filenames + sizes verbatim" rule; the existing requirement
  ("destructive UI actions surface an approval prompt with the
  actual payload") already covers this in principle.
- [`docs/integrations/google.md`](../integrations/google.md) —
  add the attachment surface to the Gmail integration spec
  with the §1 caps, the §2 allowlist, the §3 contract shape,
  and the §5 audit posture.
- [`docs/security/audit-logging.md`](../security/audit-logging.md)
  — extend the rows for `google.gmail.send.execute` and
  `google.gmail.draft.create` per §5; add a new row for
  `google.gmail.attachment.stage`.
- [`docs/risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
  — add `google.gmail.attachment.stage` as a medium-risk
  action class with reversibility = true (handle expiry) and
  `requiresFreshApproval = false`.
- [`docs/agents/task-execution.md`](../agents/task-execution.md)
  — note that the Task Execution agent may now invoke the
  send and draft-create flows with attachments.

## Consequences

### What this unblocks

- The Inbox composer can ship with the requested four-field
  form (To, Subject, Attachments, Body) plus the requested
  two actions (Send, Save as Draft).
- A real end-to-end exercise of an approval payload that
  carries content-addressable metadata for user-uploaded
  bytes — the first such exercise in the codebase.
- A symmetric attachment posture across send and draft-create,
  so a draft saved with attachments can be promoted to a send
  later (via the existing draft-promotion path) without
  re-uploading.

### What this does not unblock

Every item in §10 above. Specifically: HTML body, CC/BCC,
multi-recipient, threading with attachments, inline images,
Drive-attached files, encrypted / signed mail,
server-synthesized attachments, attachment scanning,
background / scheduled attachment sends.

### Downsides accepted

- **Memory footprint.** Up to `100 MB` of pending attachment
  bytes resident across all live handles. Acceptable for a
  single-user system; would not be acceptable for a multi-
  tenant one — but Labz is not multi-tenant
  ([ADR-0007](./0007-labeeb-first-identity.md)).
- **A backend restart drops in-flight uploads.** The operator
  must re-upload anything that hadn't reached the approval
  stage. Acceptable for an unusual event; the alternative
  (disk-backed temp) carries cleanup obligations that v1
  declines.
- **Hand-rolled MIME builder.** Has to be right. Test surface
  is real (RFC 2045 / 2046 / 2047 / 2231, base64 chunking, CRLF
  discipline, filename sanitization). The narrow surface and
  the pure-function shape keep the test cost contained.
- **The audit log grows by ~`100B` per attachment per send.**
  At Labeeb-scale (single-digit sends per day, occasionally
  with attachments) this is invisible. Documented for
  symmetry with ADR-0019 / ADR-0017's audit-volume notes.
- **The MIME allowlist is conservative and will frustrate the
  first time the operator wants to attach an SVG or HEIC.**
  Mitigation: the doc note in §2 that adding a benign format
  to the integration spec does not require a new ADR. Removing
  one does.

### Docs updated as part of this ADR

The decision is recorded here only. Every downstream doc
listed in §11 above is **deferred to `/update-memory` after
Acceptance**.

## Alternatives considered

- **Reject the widening; defer attachments indefinitely.** The
  honest baseline. The compose form ships without an
  attachments field; the request is satisfied with three of
  the four fields and a follow-up. Rejected because the
  request is well-scoped, the surface is narrow, the safety
  envelope (single-recipient + plain-text body + bounded MIME
  + per-call fresh approval) is intact, and the alternative
  is a UX regression that does not actually reduce risk — a
  user wanting to attach a PDF will attach it via the Gmail
  web UI instead, with no Labz audit trail.
- **Inline base64 in the JSON prepare body (approach 3.1a).**
  Rejected per §3.1: inflates payload, forces audit-log
  middleware to start stripping fields, and increases parse-
  time memory.
- **Multipart form-data on the prepare endpoint (3.1c).**
  Rejected per §3.1: couples upload lifecycle to
  validate-and-open-approval lifecycle; fragile audit-log
  middleware.
- **Pull `nodemailer` for MIME construction (6a).** Rejected
  per §6: adds a multi-purpose mail library for a single
  narrow use; hand-roll is well-scoped.
- **Disk-backed temp storage for staged uploads (4).**
  Considered for surviving restarts. Rejected for v1: adds
  cleanup obligations (orphan-temp-file detection, encryption-
  at-rest posture, retention policy), expands the disk-content
  attack surface beyond what the laptop-local store currently
  carries, and the failure mode it addresses (re-upload after
  restart) is recoverable and low-frequency.
- **Wider MIME allowlist (include archives, executables).**
  Rejected for v1 per §2. Archives bypass the allowlist by
  carrying arbitrary contents; executables are a delivery
  channel for recipient-side code execution. Either widening
  is a successor-ADR decision.
- **Carry an in-house attachment scanner (AV / signature check)
  before the wire send.** Rejected as out of scope. Labz is not
  a content-security gateway; recipients run their own
  scanning; adding a scanner here would invent a vendor
  dependency that the rest of the codebase has avoided.
- **Allow server-synthesized attachments** (e.g. Labz attaches a
  memory dump on instruction). Rejected as out of scope. The
  egress shape is materially different from "operator uploads
  a file"; a future ADR may widen it under its own consent
  contract.
- **A new `gmail.attachments` action class with its own approval
  gate.** Considered. Rejected: the attachment is a sub-axis of
  the send / draft-create payload, not a separate external
  action. ADR-0006 §3 / ADR-0009 §3's
  "approval-payload-shows-real-content" principle already
  covers attachment metadata when the payload contract is
  widened. A second approval prompt for the same send is UX
  noise and does not reduce risk.

## Open follow-ups

- **`security-privacy-engineer` review complete (2026-05-16).**
  Verdict: APPROVE WITH AMENDMENTS. All 17 amendments folded in
  (see front-matter). No open security-review action.
- **Drag-and-drop UX in the composer.** The contract surface
  (multipart upload, then handle ids in prepare) supports any
  client UX; whether the composer accepts drag-and-drop versus
  a file picker only is a frontend decision and does not need
  an ADR.
- **Per-session attachment count.** v1 caps at 25 live handles;
  whether that needs to grow is an operational follow-up
  (will surface as `507 attachment_capacity_exhausted` if it
  bites).
- **Cleanup of failed-upload temp files.** None today (handles
  are in-memory only); revisit if the disk-backed-temp option
  is reopened.
- **Inline images.** Deferred. The current allowlist permits
  image attachments as `multipart/mixed` parts only; inline
  references (`cid:`) require a `multipart/related` body and
  HTML, both of which remain blocked.
- **Encrypted / signed mail.** Deferred. Adds key management
  surface that v1 declines.
- **MIME allowlist widening for SVG / HEIC / Markdown.** A
  benign-format widening does not require a new ADR per §2,
  but does require an integration-spec edit + a
  `security-privacy-engineer` sign-off recorded against that
  change.
- **Whether to forbid this ADR if `JOB_BOARDS_LIVE=true` is the
  only auto-running surface live.** Not relevant — Gmail send
  is interactive in every form (ADR-0006 §2). Recorded for
  symmetry.

## Related decisions

- [ADR-0006](./0006-gmail-send-authorized.md) — the send
  contract this ADR widens (attachments axis only).
- [ADR-0009](./0009-google-comprehensive-mutation.md) §2 — the
  draft-create action class this ADR widens symmetrically.
- [ADR-0007](./0007-labeeb-first-identity.md) — single-user
  identity, under which "Labeeb's upload" is the only origin
  of attachment bytes that makes sense.
- [ADR-0021](./0021-persistent-memory-and-labeeb-transparency.md)
  §16 — Labeeb-first transparency. The attachment surface is
  *outbound*; ADR-0021's "no privacy barrier between Labeeb and
  his own data" does **not** loosen the §7a controls against
  Labz attaching internal state to an outbound mail without
  explicit operator upload.

## Audit-log invariants preserved

- Every attachment upload, every send, and every draft-create
  produces an audit entry. There is no silent path.
- Raw attachment bytes never enter the audit log. The §5 table
  records `filename`, `contentType`, `size`, `sha256` and
  nothing else of the payload.
- The five-event chain from ADR-0006 §6 (and its ADR-0009 §5
  generalization) is preserved unchanged; this ADR widens the
  *fields* recorded inside that chain, not the chain itself.
- Upload-stage refusals (`mime-blocked`, `oversize`,
  `capacity`, `handle-expired`) are themselves audit entries —
  the absence of a successful stage is a recorded event, in
  the same posture as ADR-0019's solver refusals.
