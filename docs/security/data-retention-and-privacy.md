# Data Retention and Privacy

## 1. Data classes

Every record Labz ingests or derives is tagged with a data class. The
class determines storage, access, retention, and audit requirements.

| Class           | Examples                                                                 | Default retention | Default access posture |
|-----------------|--------------------------------------------------------------------------|-------------------|------------------------|
| **Public**       | Public social posts; public job listings.                                | Long              | Read freely            |
| **Personal**     | Calendar events, GitHub activity, personal documents.                    | Bounded           | Read on need-to-know   |
| **Communications** | Email, messages, replies.                                              | Bounded, shorter  | Restricted             |
| **Sensitive**    | Health, biometric, location, financial, credentials-adjacent metadata.   | Short             | Strictly need-to-know  |
| **Derived**      | Summaries, embeddings, scores derived from any of the above.             | Inherits highest class of source(s) |

Exact retention windows are policy decisions; they belong in ADRs once
storage is chosen. Until then, treat all classes other than Public as
short-retention by default.

## 2. Minimization

- Ingest only what is needed for the use case it supports.
- Prefer **summaries over raw payloads** when the use case allows.
- **Drop** fields not needed downstream. Do not "keep just in case".
- **Aggregate** where the downstream use is statistical (e.g., daily
  averages rather than per-sample telemetry).

## 3. Source attribution

Every record stores:

- Source identifier (which integration / connection produced it).
- Ingestion path.
- Time of ingestion.
- Data class.
- Retention policy reference.
- Any redaction or transformation applied.

A record without complete attribution is **not durable memory**. It
either gets attributed or it is discarded.

## 4. Retention enforcement

- Retention is **executed**, not advisory. Records past their window
  are deleted (or redacted to summary form, when the policy explicitly
  allows).
- Retention runs through a dedicated, audit-logged job. Skipping or
  failing this job blocks new ingestion in the affected class.
- Holds (e.g., "do not delete during this workflow") are themselves
  recorded and bounded.

## 5. User rights

Labeeb must always be able to:

- **Inspect** what Labz knows in each class and from each source.
- **Export** the contents of any class in a portable form.
- **Revoke** any source. Revocation propagates: derived records lose
  their basis and are redacted or deleted per policy.
- **Delete** specific records on demand.
- **Pause** ingestion for any source without breaking the system.

These are first-class features, not afterthoughts.

## 6. LLM and external-service handling

- **Sensitive** data is not sent to third-party LLMs unless an ADR
  authorizes the specific use case and the provider's data-handling
  posture is documented.
- **Voice verification** (ADR-0032) is a minimized exception at the
  Labz backend boundary only: raw microphone audio remains in the
  browser, and only rounded acoustic features are sent to
  `/api/voice/verify` for immediate scoring and metadata-only audit.
  No voiceprint, enrollment template, or waveform is retained.
- **Passive voice listening** (ADR-0033) runs only in the browser
  while the command center is visible. Background transcripts that do
  not look addressed to Labz are dropped locally and are not retained,
  audited, or sent to `/api/chat`.
- **Communications** content is sent only when the workflow requires
  it; prompts redact to references when not.
- **Derived** records sent to external services adopt the highest
  class of their sources.

## 7. Anti-patterns (forbidden)

- Storing raw inboxes, location streams, or health time-series in
  durable memory by default.
- Ingesting a source "in case it's useful later".
- Building cross-class joins that re-identify individuals from
  Public-class data using Sensitive-class context.
- Indefinite retention with a vague "we'll set a policy later".
- Using Sensitive data to train, fine-tune, or otherwise persist
  patterns in any external model.

## 8. Open questions

- Per-class retention windows (require ADRs).
- Whether to support a "personal vault" tier that is local-only and
  never leaves Labeeb's device.
- Backup posture for durable memory without weakening retention.
- Encryption posture at rest and in transit by class.
