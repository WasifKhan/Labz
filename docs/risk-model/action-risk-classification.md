# Action Risk Classification

## 1. The three classes

### Low-risk

Actions that are:

- **Read-only** with respect to external systems, OR
- Confined to Waz's internal state, AND
- Fully reversible or no-effect, AND
- Not involving Sensitive-class data.

Examples (illustrative; none authorized to run yet):

- Summarize an authorized inbox view.
- Organize internal task records.
- Generate a draft that is never sent.
- Produce a daily briefing for Wasif.

**Policy:** May execute without per-action approval. Always audit-logged.

### Medium-risk

Actions that:

- Change personal state but are **reversible** or **low-impact**, OR
- Involve Personal- or Communications-class data, OR
- Modify Waz's own operational configuration in ways that affect
  future behavior.

Examples:

- Move an email to a folder.
- Reschedule a calendar event between Wasif's own slots.
- Star or save a job listing for review.
- Adjust a notification preference within a category Wasif has
  enabled.

**Policy:** Approval required, **unless** Wasif has issued a current,
scope-matching standing approval for the action class. Always
audit-logged. Standing approvals are time-bounded and revocable.

### High-risk

Actions that are any of:

- **External communication** (send email, message, post, reply).
- **Deletion** of email, files, posts, comments, calendar entries,
  repository content, or anything not internally reversible.
- **Public** posting or replying.
- **Modifying calendar commitments** that involve other people.
- **Accessing highly private data** (full inbox content, location
  history, biometric/health streams) beyond what a workflow
  strictly requires.
- **Account-settings changes** on any connected service.
- **Sharing personal information externally.**
- **Financial commitments** of any kind.
- **Anything irreversible** that wasn't already in a lower class.

**Policy:** **Always** requires fresh, explicit, per-action approval.
Caching is not permitted. Standing approvals do not cover this class.
Always audit-logged with full context.

**Named carve-out — `jobs.application.*`
([ADR-0010](../adr/0010-one-click-job-apply.md)).** The
`jobs.application.apply` and `jobs.application.submit` action
classes are reclassified to **low-risk** and do **not** require a
fresh approval. The substantive safety guarantee for the apply flow
is the §12 code-level deferral of the real third-party POST, not the
approval gate. Every other historically-high-risk action class
retains its fresh-approval requirement. The carve-out is named and
scoped — it does **not** generalise.

## 2. How to classify

1. **Does it touch external systems?** If no, it's at most low-risk
   (unless it modifies operational configuration — then medium).
2. **Is the data class Sensitive?** Then at least medium; often
   high.
3. **Is the action reversible?** If no, it's at least medium; for
   high-impact irreversibility, high.
4. **Could a mistake be visible to other people?** (publish,
   communicate, apply, post) — high.
5. **Could a mistake cost money or commit Wasif to something?** —
   high.
6. **Could the same action, repeated by mistake, cause harm?** —
   raise the class.

When in doubt, classify **higher**. A high-risk classification that
turns out to be unnecessary is a friction cost. A low-risk
classification that turns out to be wrong is a safety incident.

## 3. Examples mapped

| Action                                                | Class    |
|-------------------------------------------------------|----------|
| Generate a daily briefing summary                     | Low      |
| Draft (not send) an email reply                       | Low      |
| Move an authorized email to a label                   | Medium   |
| Reschedule a personal calendar block (no attendees)   | Medium   |
| Send the drafted email                                | High     |
| Reply publicly to a social media post                 | High     |
| Apply to a job posting (one-click; ADR-0010 carve-out) | **Low**  |
| Real third-party POST against an ATS submit endpoint  | Blocked  |
| Auto-solve a CAPTCHA inside a jobs.application.apply (ADR-0019 Band A) | **Medium** (consent inherited from parent) |
| Delete an email or thread                             | High     |
| Reschedule a meeting that has external attendees      | High     |
| Read full inbox content beyond what a workflow needs  | High     |
| Save an article reference to a personal reading list  | Low      |
| Change a connected account's notification settings    | High     |
| Buy something on Wasif's behalf                       | High     |

(This table is intentionally short — it sets defaults. Real
classifications live in each integration spec.)

### Google mutation action classes (ADR-0009)

Authorized by
[`../adr/0009-google-comprehensive-mutation.md`](../adr/0009-google-comprehensive-mutation.md)
§2. Each entry below appears in the integration spec at
[`../integrations/google.md`](../integrations/google.md) §5 and in
the Task Execution agent's authorized-classes list at
[`../agents/task-execution.md`](../agents/task-execution.md) §4.

| Action class                                          | Class    | Reversibility                       | Fresh approval |
|-------------------------------------------------------|----------|-------------------------------------|----------------|
| `google.gmail.message.read`                           | Low      | Reversible                          | No             |
| `google.calendar.event.read`                          | Low      | Reversible                          | No             |
| `google.drive.file.read`                              | Low      | Reversible                          | No             |
| `google.drive.file.preview` *(from ADR-0011 follow-up)* | Low    | Reversible                          | No             |
| `google.drive.file.content.stream` *(from ADR-0012)*  | Low      | Reversible                          | No             |
| `google.gmail.draft.suggest` *(from ADR-0011)*        | Low      | Reversible                          | No             |
| `google.gmail.draft.create`                           | Medium   | Reversible                          | No             |
| `google.gmail.message.modify-labels`                  | Medium   | Reversible                          | No             |
| `google.gmail.message.trash`                          | Medium   | Reversible (Gmail 30-day trash)     | No             |
| `google.gmail.message.delete`                         | High     | Irreversible                        | **Yes**        |
| `google.gmail.send.execute` *(from ADR-0006)*         | High     | Irreversible                        | **Yes**        |
| `google.calendar.event.create`                        | Medium   | Reversible                          | No             |
| `google.calendar.event.modify` (attendees `= {self}`) | Medium   | Reversible                          | No             |
| `google.calendar.event.modify.shared` (any non-Wasif attendee) | High | Reversible-but-visible        | **Yes**        |
| `google.calendar.event.delete`                        | High     | Irreversible                        | **Yes**        |
| `google.drive.file.create`                            | Medium   | Reversible                          | No             |
| `google.drive.file.update-content`                    | Medium   | Reversible (revision history)       | No             |
| `google.drive.file.rename`                            | Medium   | Reversible                          | No             |
| `google.drive.file.move`                              | Medium   | Reversible                          | No             |
| `google.drive.file.delete`                            | High     | Irreversible (trash not durable)    | **Yes**        |
| `google.drive.permission.modify`                      | High     | Irreversible-in-practice            | **Yes**        |
| `google.docs.document.modify`                         | Medium   | Reversible (revision history)       | No             |
| `google.contacts.contact.create`                      | Low      | Reversible                          | No             |
| `google.contacts.contact.modify`                      | Medium   | Reversible                          | No             |
| `google.contacts.contact.delete`                      | High     | Irreversible                        | **Yes**        |

### Gmail attachment-stage action class (ADR-0030)

Authorized by
[`../adr/0030-gmail-attachments.md`](../adr/0030-gmail-attachments.md).
The upload endpoint terminates inside the Waz backend and never
touches Google; it stages user-supplied bytes in process memory
under an opaque per-session handle that the send /
draft-create prepare legs later reference by id. The action class
is local-only — no external mutation, no Google API call — but
its existence widens the trust boundary the codebase carries
(user-uploaded bytes crossing into the outbound Gmail mutation
surface), which is why it gets its own audit entry and a
medium-risk classification rather than low. Consent for the
outbound send is still gated by the parent `google.gmail.send.execute`
fresh approval whose approval card shows each attachment's
`filename`, `contentType`, `size`, and `sha256Prefix` verbatim
(ADR-0030 §3.3).

| Action class                            | Class  | Reversibility                            | Fresh approval |
|-----------------------------------------|--------|------------------------------------------|----------------|
| `google.gmail.attachment.stage`         | Medium | Reversible (handle expiry / cancel)      | No             |

The `google.gmail.send.prepare` and
`google.gmail.draft.prepare-create` action classes retain their
existing risk classification (medium, no fresh approval) — ADR-
0030 widens their **payload** shape with `attachments?: string[]`
but does not change the gate. Likewise
`google.gmail.send.execute` (high, fresh approval) and
`google.gmail.draft.create` (medium, no fresh approval) keep their
existing fresh-approval posture unchanged; the approval payload
now additionally includes each attachment's `filename`,
`contentType`, `size`, and `sha256Prefix`.

### CAPTCHA-solver action class (ADR-0019 Band A)

Authorized by
[`../adr/0019-automated-captcha-resolution.md`](../adr/0019-automated-captcha-resolution.md)
under **Band A** (`jobs.application.*` only). Bands B and C remain
unaccepted. The solver fires only as a sub-step of an already-
authorized apply attempt; consent is inherited from the parent
action and a fresh approval is **not** requested. The medium-risk
classification reflects the third-party state change a solve
produces (a token is issued against Wasif's solver account) plus
the audit shape spelled out in
[`../security/audit-logging.md`](../security/audit-logging.md).

| Action class         | Class  | Reversibility | Fresh approval |
|----------------------|--------|---------------|----------------|
| `waz.captcha.solve`  | Medium | Irreversible  | No (inherited) |

Guardrails encoded in code (`apps/backend/src/services/captcha/solver.ts`):

- Refuses any `parentActionClass` outside `{"jobs.application.apply",
  "jobs.application.submit"}`.
- Refuses any `(parentActionClass, challengeType)` pair not in
  `CAPTCHA_SOLVER_ALLOWLIST`.
- Refuses when `CAPTCHA_SOLVER_LIVE=false`, the provider is
  misconfigured, or the API key is blank.
- Local rate-limit floor: 3 solves / rolling 60 s, 50 solves /
  rolling 24 h. Refusals are themselves audit-logged with
  `outcome: "denied"`.
- One-solve-per-`(parentActionId, challengeInstanceId)` idempotency.
- Auth-kind blockers (password / MFA / OTP) are explicitly not
  solver-eligible.

A solver failure on any path falls back to the existing
`needs_user_action` short-circuit for the apply.

### Voice action classes (ADR-0020, ADR-0032)

Voice output is authorized by
[`ADR-0020`](../adr/0020-openai-tts-voice-agent.md), with provider
defaults superseded by
[`ADR-0029`](../adr/0029-elevenlabs-default-tts.md). Spoken-input
verification is authorized by
[`ADR-0032`](../adr/0032-voice-similarity-gate.md).

`waz.voice.verify` is intentionally narrow: the browser derives a
short-lived feature vector locally and sends only rounded acoustic
features to the backend. Raw microphone audio, waveform samples,
recognized transcript audio, and reusable voiceprints are not stored
or sent to a third-party verifier. This keeps the implemented action
low-risk. A future speaker-enrollment store or third-party biometric
verification provider would be Sensitive-class and requires a new ADR
and risk reclassification.

| Action class         | Class | Reversibility | Fresh approval |
|----------------------|-------|---------------|----------------|
| `waz.voice.speak`    | Low   | Reversible    | No             |
| `waz.voice.verify`   | Low   | Reversible    | No             |

### Preferences action classes (ADR-0015)

Authorized by
[`../adr/0015-active-widget-orchestration-and-preferences.md`](../adr/0015-active-widget-orchestration-and-preferences.md).
The store is local-only SQLite; no external system is ever touched.
The act of issuing the write *is* Wasif's authorisation; the audit
log records each call (key, source, value-type metadata — never the
value itself).

| Action class           | Class | Reversibility | Fresh approval |
|------------------------|-------|---------------|----------------|
| `preferences.read`     | Low   | Reversible    | No             |
| `preferences.write`    | Low   | Reversible    | No             |
| `preferences.delete`   | Low   | Reversible    | No             |

Two ADR-0009 specifics worth restating here:

- **Calendar-modify attendee tier split.** Modifying an event with
  attendees `= {self}` is medium-risk. The instant the event has any
  non-Wasif attendee, the action class changes to
  `google.calendar.event.modify.shared`, which is high-risk and
  requires a **fresh** approval — because the change is externally
  visible to those attendees (ADR-0009 §2 + §4).
  Risk-classification logic gets exhaustive tests per root
  [`CLAUDE.md`](../../CLAUDE.md) §10 — a medium classification for
  what is actually a shared modify is a safety incident.
- **`google.drive.permission.modify` is uniformly high-risk and
  fresh-approval, regardless of whether the diff is a grant, a
  revoke, a role change, or a link-sharing toggle.** It is the only
  ADR-0009 action class whose effect is externally-visible sharing
  of personal information, and the gate does not distinguish
  "tightening" from "loosening" — both flow through fresh approval
  with the full ACL diff in the preview (ADR-0009 §3 + §4).

## 4. Reversibility classes

Independent of risk class but informs it:

- **Reversible** — Waz can undo the action programmatically with no
  external trace beyond audit.
- **Partially reversible** — Some effects can be undone; some
  (e.g., notifications already delivered) cannot.
- **Irreversible** — Cannot be undone by Waz once executed. Always
  at least medium; usually high.

## 5. Anti-patterns (forbidden)

- "Bulk-approve" prompts that bundle high-risk actions into a single
  click.
- LLM-generated reclassifications that lower an action's risk
  without human policy change.
- Re-using an old approval token for a new action.
- Treating draft+autosend as low-risk because "the draft step was
  reviewed earlier".
