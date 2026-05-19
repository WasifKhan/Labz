# Agent 2 — Personal Context and Memory

## 1. Purpose

Build and maintain a structured, attributed, policy-governed model of
Labeeb's life from the sources he has authorized. This agent is Labz's
understanding layer for AI Labeeb: the memory/context engine that lets
Labz answer as Labeeb's AI replica rather than as a generic assistant. It
is **read-heavy** but the **only** agent allowed to write durable
memory.

## 2. Scope

**In scope**

- Ingestion of authorized signals from connected sources.
- Normalization, deduplication, and entity resolution across sources.
- Construction and maintenance of the personal knowledge graph.
- Durable preference, goal, relationship, and routine memory.
- Episodic activity timelines.
- Operational state needed by active workflows.
- Source attribution on every record.
- Enforcement of per-layer retention and access policy.
- Serving read views to other agents on a need-to-know basis.
- **Personal-fact resolution** — given a request for a fact about
  Labeeb (date of birth, primary email, next calendar event, recent
  inbox subject lines, …), return either a source-attributed answer
  or a structured *cannot-resolve* reason
  (`not-configured`, `not-connected`, `scope-missing`, `not-found`).
  This is the seam the chat path consults before falling back to the
  LLM (see [ADR-0007](../adr/0007-labeeb-first-identity.md) §4).
- **AI-Labeeb pronoun and identity resolution.** When agents receive
  user-authored text, "I / me / my / myself / mine / we / us / our /
  Labeeb / AI Labeeb / Labz" resolve through the ADR-0031 frame: real
  Labeeb is the human user and Labz is AI Labeeb. The personal-context
  agent owns the canonical Labeeb identity record (display name +
  primary email) loaded from local configuration at boot.
- **Shared-context answers.** Questions like "Where did we go to high
  school?", "What do we care about right now?", and "What do we know
  about Mia?" are Labeeb-memory lookups. Return source-attributed
  answers when loaded; otherwise return a structured unavailable state
  that callers can render naturally as "I don't have that memory
  loaded yet."

**Out of scope**

- Authorization decisions (delegated to Agent 1).
- Side-effecting actions (Agent 3).
- Alerting and notification policy (Agent 4).
- Multi-step orchestration (Agent 5).

## 3. Responsibilities

- **Ingest only authorized sources.** Each ingestion path is registered
  with Agent 1 and declares its scope.
- **Attribute every record** with source, time, ingestion path, and
  policy class.
- **Classify** records into the four memory layers
  (see [`../memory/memory-architecture.md`](../memory/memory-architecture.md)):
  durable, episodic, operational, sensitive.
- **Apply data minimization.** If a richer record isn't needed, store
  the summary, not the raw payload.
- **Enforce retention.** Episodic records expire on schedule;
  sensitive records have stricter, often shorter, retention.
- **Honor revocation.** When a source is revoked, all derived records
  must be revocable in turn; cached derivations must be invalidated.
- **Resolve entities** (people, projects, places, devices) across
  sources without merging unrelated identities.
- **Expose read views** to other agents that are filtered by the
  caller's authorization context.
- **Never expose raw secrets** in any read view.

## 4. Inputs

- Authorized event streams and pulls from connected integrations.
- User-provided facts and corrections.
- Workflow state updates from the Orchestration Agent.

## 5. Outputs and side effects

- Memory writes (durable, episodic, operational, sensitive layers).
- Read views to other agents.
- Memory-policy enforcement events (expiration, revocation propagation,
  redaction).

## 6. Approval and audit obligations

- Writes that touch the **sensitive** layer must be audit-logged with
  a justification reference (which workflow / which input produced
  them).
- Bulk operations (mass delete, mass redact, cross-source merges) are
  themselves classified as actions and gated.
- User-facing memory inspection and revocation are first-class
  features, not afterthoughts.

## 7. Failure modes

- **Ambiguous entity resolution.** Prefer keeping entities separate
  over wrongly merging. Surface the ambiguity for resolution.
- **Conflicting facts across sources.** Record both with provenance;
  the read view exposes the conflict rather than silently picking.
- **Ingestion source unreachable.** Mark the gap; do not silently
  extrapolate or fabricate.
- **Retention policy missing.** Treat as sensitive by default and
  alert.
- **Schema drift in an integration.** Quarantine the affected records;
  do not write to durable memory until reviewed.
- **Personal-fact requested but source is unavailable.** Return a
  structured *cannot-resolve* reason that distinguishes
  `not-configured` from `not-connected` from `scope-missing` from
  `not-found`. Callers must surface the broken plumbing instead of
  degrading into "I don't know" (root CLAUDE.md §5.5 /
  [ADR-0007](../adr/0007-labeeb-first-identity.md) §4).

## 8. Open questions

- Persistence layer(s) — relational, document, graph, vector, or a
  mix. ADR required.
- Embedding strategy for semantic recall (if any).
- Where the knowledge graph lives vs. where raw episodic records
  live.
- Inspection / revocation UI surface.
- Local-only vs. cloud storage for the sensitive layer.
- Cross-device synchronization model.
