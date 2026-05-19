# Audit Logging

## 1. Contract

The audit log is an **append-only, queryable, durable** record of:

- Every external action Labz takes on Labeeb's behalf.
- Every approval decision (granted, denied, expired).
- Every credential access and rotation event.
- Every revocation and its propagation.
- Every write to the **Sensitive** memory class.
- Every notification sent to Labeeb.
- Every workflow start, step transition, and termination.
- Every authorization decision (allow / deny / require-approval).
- Every anomaly the security agent flags.

If any of the above happens and is not logged, that is a **critical
bug**.

## 2. What an entry contains

At minimum:

- Stable entry id.
- Timestamp (ingest-time and event-time when they differ).
- Actor (agent name / agent instance / workflow id).
- Caller chain when one agent is acting at another's request.
- Action class and risk classification.
- Target (system, integration, resource id — never raw payload of
  secrets).
- Inputs (with sensitive fields referenced, not embedded).
- Outcome (success / failure / partial / denied / timed-out).
- Approval reference, if any.
- Reversibility class of the action.
- Source signal that triggered the workflow.

## 3. What an entry never contains

- Raw credentials, tokens, refresh tokens, private keys, passwords.
- Full payloads of sensitive personal data (link by reference into
  the sensitive memory store; do not duplicate into the log).
- LLM prompts or completions that would re-leak sensitive data; if
  needed for forensics, store a redacted version.

## 4. Properties

- **Append-only.** Updates and deletes against the log are themselves
  audit events and require explicit, scoped capability.
- **Durable.** Loss of audit-log availability blocks dependent
  actions; it does not allow them through.
- **Tamper-evident.** Implementation should make undetected mutation
  impractical (specifics decided in an ADR once the storage tier is
  chosen).
- **Queryable.** Labeeb can answer "what has Labz done on my behalf?"
  exhaustively at any time.

## 5. Failure mode

When the audit-log write path is unavailable:

- All **medium-** and **high-risk** actions block until it returns.
- **Low-risk** actions may queue, depending on policy, but only if
  the queue itself is durable and the resulting entries are written
  before any side effect becomes externally visible.
- Notifications about the outage are themselves audit events; the
  outage notification path is the highest-priority alert channel.

## 6. Anti-patterns (forbidden)

- "Best-effort" audit writes that proceed without acknowledgment.
- Logging the audit log to itself in a way that risks loops.
- Sampling audit events for high-volume action classes.
- Mutating past entries to "correct" them; corrections are new
  entries that reference the original.

## 7. Mutation-chain discipline

Every external mutation Labz executes — at minimum every action
class authorized by
[`../adr/0006-gmail-send-authorized.md`](../adr/0006-gmail-send-authorized.md)
and
[`../adr/0009-google-comprehensive-mutation.md`](../adr/0009-google-comprehensive-mutation.md)
§5, and by symmetry every future mutation action class — emits a
**five-event chain**, in order:

```
<action_class>.prepare            (attempt, validation outcome)
labz.approvals.issued              (approval id, action class, target)
labz.approvals.granted | denied    (approver identity, timestamp)
<action_class>.execute            (attempt)
<action_class>.execute            (outcome: success / failure, provider id)
```

The chain is the contract. A mutation that emits a subset of these
events — or that skips the `prepare` / `approvals.*` legs — is a
critical bug. The same chain shape applies whether the action
class requires a fresh per-action approval or runs under a
standing approval; the `approvals.issued` / `granted` events are
emitted either way so the audit log is symmetric.

### 7.1 Prepare-leg required fields

The `<action_class>.prepare` audit entry carries the same Required-
field set as `<action_class>.execute`, **except** for provider-side
identifiers (message id, event id, file id, permission id) and the
`outcome` enum value that only the execute leg can populate. The
prepare leg's outcome is `success` when an approval is issued and
`failure` when authorization rejects the request. Provider-side
identifiers are absent from the prepare leg by definition — the
prepare call never touches the upstream provider, so no provider
id exists yet (ADR-0006 §2; ADR-0009 §3).

## 8. Redaction rules for mutation audit records

Per ADR-0009 §5, audit records for mutation classes **never**
persist:

- Email body text, including drafts and sends.
- Attendee email addresses (calendar mutations record structural
  summaries only; principal addresses appear only in the
  `permission.modify` grant-side record described below).
- File content bytes.
- Contact PII fields (phone numbers, postal addresses, notes).
- Full diff text for Docs / Calendar / Drive content edits.

Audit records carry instead, where structural integrity is needed:

- **SHA-256 hashes of the canonicalized before/after payloads** for
  the relevant resource. The canonicalization rule is per action
  class (Calendar event JSON normalized by key order; Doc content
  rendered to a stable textual form; Drive file content hashed
  byte-stream).
- **Structural change summaries** — e.g., for Docs modify:
  "`{paragraphs_added: 1, paragraphs_removed: 0, paragraphs_modified: 2}`";
  for Calendar modify: "`{title: changed, description: changed, attendees: unchanged}`";
  for Drive permission modify: counts of principals added /
  removed / role-changed plus link-sharing state transitions.

The full mutation preview lives in the approval payload (ADR-0009
§3) and the ephemeral approval UI only. Once an approval is
granted or denied, the preview is dropped; the audit log keeps the
structural summary and the content hashes. This is a deliberate
retention / privacy tradeoff — the audit log proves "something
changed at time T; here is its fingerprint" without becoming a
second copy of the user's Gmail / Calendar / Drive content.

### 8.1 Per-action-class required-fields table (ADR-0009 mutation set)

For each mutation class authorized by ADR-0009, the `execute`-leg
audit record carries the **Required** fields and forbids the
**Forbidden** ones. Common required fields (entry id, timestamp,
actor, action class, risk class, target, approval reference,
reversibility, outcome) are omitted from the table — they apply to
every entry per §2 above.

| Action class                                          | Required (in addition to §2 common fields)                                                          | Forbidden                                                                                                |
|-------------------------------------------------------|------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------|
| `google.gmail.attachment.stage` *(ADR-0030)*          | `handleId`, `filename` (NFC-sanitized), `contentType` (canonicalized), `size`, `sha256`. Outcome is `success` or one of `mime-blocked`, `oversize`, `capacity`, `handle-expired`. The `handleId` is the **forensic join key** into the `prepare` / `execute` legs that later consume it — joining stage → prepare → execute on `handleId` proves the bytes hashed at stage are the bytes that went out on the wire. | Raw bytes; any decoded preview text or rendered image                                                    |
| `google.gmail.send.prepare` *(ADR-0030)*              | `attachmentCount`, and per attachment `{ handleId, sha256 }`. This is the load-bearing audit-chain binding from ADR-0030 §5 — without it, the five-event chain (§7 above) has a silent prepare leg for any send that carries attachments. The execute leg's per-attachment `sha256` must match the prepare leg's by `handleId`. | Raw bytes; filename / contentType (redundant with the stage row, joinable via `handleId`)                |
| `google.gmail.draft.prepare-create` *(ADR-0030)*      | As `google.gmail.send.prepare`: `attachmentCount`, and per attachment `{ handleId, sha256 }`.        | Raw bytes; filename / contentType (redundant with the stage row, joinable via `handleId`)                |
| `google.gmail.draft.create`                           | Recipient address, subject, body length, draft id. **Per ADR-0030**, when attachments are present: `attachmentCount`, and per attachment `{ handleId, filename, contentType, size, sha256 }`. | Body text; attachment bytes; per-attachment content preview                                              |
| `google.gmail.message.modify-labels`                  | Message id, labels-added list, labels-removed list                                                   | Body, snippet, subject                                                                                   |
| `google.gmail.message.trash`                          | Message id, thread id                                                                                | Body, snippet, subject                                                                                   |
| `google.gmail.message.delete`                         | Message id, thread id, before-content SHA-256                                                        | Body, snippet, subject                                                                                   |
| `google.gmail.send.execute`                           | Recipient address, subject, body length (per ADR-0006 §6). **Per ADR-0030**, when attachments are present: `attachmentCount`, and per attachment `{ handleId, filename, contentType, size, sha256 }`. | Body text, attachment bytes, per-attachment content preview, headers beyond From/To/Subject              |
| `google.calendar.event.create`                        | Event id, calendar id, before-hash (`null`), after-hash, structural summary                          | Attendee email addresses, event description text, location detail beyond structural-summary flag         |
| `google.calendar.event.modify`                        | Event id, calendar id, before-hash, after-hash, structural summary (`{field: changed | unchanged}`) | Attendee email addresses, description / location diff text                                               |
| `google.calendar.event.modify.shared`                 | As `event.modify` **plus** attendee-count delta, externally-visible-change flag = true               | Attendee email addresses, description / location diff text                                               |
| `google.calendar.event.delete`                        | Event id, calendar id, final content hash, cancellation-notice-dispatched flag                       | Attendee email addresses, description / location text                                                    |
| `google.drive.file.create`                            | File id, parent id, mime type, size, after-hash                                                      | File content bytes                                                                                       |
| `google.drive.file.update-content`                    | File id, mime type, size before / after, before-hash, after-hash                                     | File content bytes                                                                                       |
| `google.drive.file.rename`                            | File id, old name, new name                                                                          | File content                                                                                             |
| `google.drive.file.move`                              | File id, old parent id, new parent id                                                                | File content                                                                                             |
| `google.drive.file.delete`                            | File id, path / target identifier, size, final content hash                                          | File content bytes                                                                                       |
| `google.drive.permission.modify`                      | File id, structural diff (principals-added count, principals-removed count, role-changes count, link-sharing transitions); **principal email addresses** are recorded **only** for ACL grants (the ACL is externally visible anyway). Principals removed are recorded by Google's opaque id when supplied, otherwise by hash. | Principal email addresses for removals when Google supplies an opaque id; any other PII                  |
| `google.docs.document.modify`                         | Document id, structural summary (`{paragraphs_added, paragraphs_removed, paragraphs_modified}`), before-hash, after-hash | Diff text, paragraph content                                                                             |
| `google.contacts.contact.create`                      | Contact id, after-hash                                                                               | Names, phone numbers, postal addresses, notes, any other contact PII                                     |
| `google.contacts.contact.modify`                      | Contact id, before-hash, after-hash, structural summary (`{fields_changed: [...]}` — field names only) | Field values before / after; contact PII                                                                 |
| `google.contacts.contact.delete`                      | Contact id, final content hash                                                                       | Contact PII                                                                                              |
| `labz.captcha.solve` *(ADR-0019 Band A)*               | `parentActionClass`, `parentActionId`, `provider`, `challengeType`, `surfaceHost`, `responseTokenLength` (integer), `latencyMs`, `outcome`, `errorClass` (on non-`solved` outcomes) | Response token, sitekey, page DOM, page URL parameters, challenge image / audio, observed cookies, observed form values, any credential seen on the page |

Deletes are the only place the audit log preserves a "what existed
before deletion" fingerprint — the final content hash — because
the operation is irreversible and the hash is the last forensic
handle left (ADR-0009 §5).

For `google.contacts.contact.modify`, the `fields_changed` summary
contains **only field names** drawn from a fixed enum
(`displayName`, `emails`, `phoneNumbers`, `addresses`, `birthday`,
`organizations`, `relations`, `notes`, and similar). The audit
record never contains field values, never contains counts of
email or phone entries, and never contains content. The structural
summary is the entirety of what is recorded.

### 8.2 Content-hash canonicalization

Content hashes referenced in §8.1 are SHA-256 hex digests over the
canonicalized payload. Canonicalization is **recursive key-sorted
JSON with stable property order**; primitive values pass through
unchanged; arrays are not reordered (order is part of the
fingerprint). For principal-identifier hashes (e.g., the
`drive.permission.modify` removed-principals path when no opaque
permission id is supplied by the provider), the hash input is the
**lowercased email address** — never the raw address, never the
display name.

This canonicalization is the contract. Per-payload-type extensions
(Calendar event JSON normalization, Doc content rendering, Drive
binary streams) remain open per §9 below; the JSON-key-sorted rule
is the floor.

### 8.3 Voice verification audit records

`labz.voice.verify` (ADR-0032) records only minimized acoustic feature
metadata derived in the browser. Required fields: `score`,
`threshold`, `reason`, `profileId`, `durationMs`, `sampleRate`,
`voicedRatio`, `meanPitchHz`, `pitchStdHz`,
`spectralCentroidHz`, `spectralRolloffHz`, `rmsDb`,
`zeroCrossingRate`, and `rawAudioStored=false`.

Forbidden fields: raw audio bytes, waveform samples, microphone
chunks, reusable voiceprints, enrollment templates, and recognized
transcript content. Failed checks use `outcome: "denied"` and are
still audit records.

## 9. Open questions

- Storage tier (local, cloud, hybrid). ADR required.
- Retention window for audit (typically long; specifics by ADR).
- Tamper-evidence mechanism (hash chain, signed entries, external
  notarization).
- Inspection surface for Labeeb (CLI, app, web).
- Per-payload-type canonicalization extensions on top of the §8.2
  JSON-key-sorted floor (Calendar event JSON normalization beyond
  key order; Doc content rendering to a stable textual form; Drive
  binary streams). ADR-0009 §5 names the hashing discipline; §8.2
  in this doc sets the JSON canonicalization rule; per-type
  extensions remain a follow-up.
