# Architectural Decision Records (ADRs)

An ADR is a short, durable record of a decision Labz has made: what
was decided, why, and what the alternatives were. ADRs are the only
place "we should consider X" becomes "we are doing X".

## How to add one

1. Copy [`template.md`](./template.md) to `NNNN-short-title.md`
   where `NNNN` is the next zero-padded id.
2. Fill in every section.
3. Set `Status: Proposed`.
4. When accepted, change to `Status: Accepted` and link from any
   doc whose content depends on the decision.
5. If superseded later, change to `Status: Superseded by ADR-XXXX`
   and leave the file in place. ADRs are append-mostly; we
   preserve history.

## Index

- [`0001-decisions-deferred.md`](./0001-decisions-deferred.md) —
  Records the intentional non-decisions at repository
  initialization.
- [`0007-labeeb-first-identity.md`](./0007-labeeb-first-identity.md) —
  **Accepted (2026-05-13).** Fixes single-user Labeeb identity,
  pronoun resolution, and the missing-integration-vs-missing-fact
  rule.
- [`0030-gmail-attachments.md`](./0030-gmail-attachments.md) —
  **Accepted (2026-05-16).** Amends ADR-0006 / ADR-0009 §2 to
  authorize plain-text Gmail sends and draft creates carrying
  user-supplied file attachments. Bounded MIME allowlist, 10
  attachments per message, 25 MB per-file and per-message raw
  caps, in-memory staged storage, env-gated by
  `LABZ_GMAIL_ATTACHMENTS_LIVE`. `security-privacy-engineer`
  review: APPROVE WITH AMENDMENTS, 17 amendments folded in.
- [`0031-ai-labeeb-identity.md`](./0031-ai-labeeb-identity.md) —
  **Accepted (2026-05-16).** Establishes Labz as AI Labeeb, "Labz" as
  the casual name for AI Labeeb, real Labeeb as the human authority,
  shared-context pronoun behavior, identity banter boundaries, and
  deterministic direct-identity answers.
- [`0032-voice-similarity-gate.md`](./0032-voice-similarity-gate.md) —
  **Accepted (2026-05-16).** Adds a local-first voice similarity
  check for spoken input: raw microphone audio stays in the browser,
  minimized acoustic features are scored and audited by
  `/api/voice/verify`, and failed voice checks return only
  "Sorry, I only talk to Labeeb".
- [`0033-passive-voice-listening.md`](./0033-passive-voice-listening.md) —
  **Accepted (2026-05-16).** Makes Labz passively listen while the
  command center is visible, drops non-addressed background speech
  locally, and sends only Labz-addressed candidate prompts through the
  ADR-0032 voice verifier before dispatch.
