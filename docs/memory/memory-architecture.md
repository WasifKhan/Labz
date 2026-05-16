# Memory Architecture

Waz separates memory into four conceptual **layers** based on what
the data is *for*. Each record also carries a **data class** (see
[`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md))
that governs storage, access, and retention. Layer and data class are
independent dimensions.

## Layers

### Durable memory

Stable facts about Wasif and his world.

- Preferences (what he wants and how he wants it).
- Policies (the standing rules he has set for Waz).
- Goals (long-running objectives).
- Relationships (people who matter, how they relate).
- Recurring patterns (routines, weekly rhythms).
- Long-term projects.

Properties:

- Slow-changing.
- High value per record.
- Long retention by default.
- Source-attributed.
- Updated by deliberate fact / preference / policy events, not by
  passive ingestion.

### Episodic memory

Recent activity, traces, summaries.

- Daily / weekly timelines.
- Event summaries.
- Interaction histories.
- Temporary context for in-flight reasoning.

Properties:

- Fast-growing.
- Lower per-record value.
- Shorter retention by default; older entries roll up into summaries
  in the durable layer when they carry stable signal.

### Operational memory

The system's working state.

- Active tasks.
- Pending approvals.
- Drafts awaiting review.
- Retry queues.
- Scheduled jobs.
- Workflow state machines.

Properties:

- Short-lived per record (lives for the duration of the workflow).
- Highly consistent — durability requirements similar to a job
  queue.
- Indexed by workflow id; cross-referenced in the audit log.

### Sensitive memory

A separate layer (not just a class) for the most private data.

- Full biometric / health time-series.
- Detailed location history.
- Financial details.
- Anything whose accidental disclosure would meaningfully harm
  Wasif.

Properties:

- Strictest access policy: need-to-know, justified per access.
- Strictest retention: shortest viable window, often summary-only in
  durable memory.
- Strictly excluded from LLM prompts unless an ADR authorizes a
  specific use case.
- Every read and write produces an audit entry.

## Rules across all layers

1. **Source attribution is mandatory.** A record without a source
   is not durable.
2. **Data minimization.** Prefer summaries; drop fields not needed
   downstream; aggregate where the use case is statistical.
3. **Layer doesn't reduce class.** Putting Sensitive-class data in
   Episodic memory doesn't make it less sensitive.
4. **Revocation propagates.** When a source is revoked, derived
   records lose their basis and are redacted or deleted.
5. **Inspection is a feature.** Wasif must be able to see what's
   in each layer, scoped by source, class, and time.
6. **No layer is an unbounded dump.** Each has a stated retention
   posture and an enforced expiration / rollup path.

## Durable-layer foundation storage (ADR-0015)

The first persistent durable-layer store landed with
[ADR-0015](../adr/0015-active-widget-orchestration-and-preferences.md):
a flat key/JSON-value preference table in the backend SQLite,
managed by `apps/backend/src/services/preferences.ts` and reached
over `/api/preferences`.

| Column      | Notes                                                                  |
|-------------|------------------------------------------------------------------------|
| `key`       | Stable, dotted ASCII path (e.g. `jobs.compensation.floor`).            |
| `value_json`| JSON-encoded value. Shape is per-key convention, not schema-enforced.  |
| `source`    | `user` \| `inferred` \| `system` — for the future inspection surface.  |
| `note`      | Short human note; rendered into the inspection UI and into prompts.    |
| `updated_at`| ISO timestamp; last write wins.                                        |

Reserved keys (initial set; new keys do **not** require an ADR):

| Key                          | Value shape                                              |
|------------------------------|----------------------------------------------------------|
| `jobs.compensation.floor`    | `{ amount, currency, basis: "annual" \| "hourly" }`      |
| `jobs.locations.preferred`   | `string[]`                                                |
| `email.tone.default`         | `"warm"` \| `"neutral"` \| `"crisp"`                       |
| `email.signoff`              | `string`                                                  |

`PersonalContextService.listPreferences()` reads the store at prompt-
build time so chat (ADR-0003) and Gmail draft suggestions (ADR-0011)
both pick the preferences up automatically — no separate LLM
consumer was added.

The foundation store deliberately does **not** implement (each gets
its own ADR when wanted):

- Multi-source attribution beyond the single `source` enum.
- Retention policies / sensitive-layer isolation.
- Per-key value-shape validation.
- Embedding-based or semantic recall.
- Cross-device sync.

## Persistent memory storage (ADR-0021)

[ADR-0021](../adr/0021-persistent-memory-and-wasif-transparency.md)
adds the persistent multi-layer store the spec was waiting for.
Four new SQLite tables under `apps/backend/src/db/schema.ts`
(schema_version = 8):

| Table                   | Layer maps to     | Notes                                                                  |
|-------------------------|-------------------|------------------------------------------------------------------------|
| `conversation_messages` | Episodic          | Append-only chat log; one-year retention by default.                   |
| `conversation_sessions` | Episodic          | Per-session rolling summary, surface, last activity.                   |
| `memory_records`        | Durable           | Free-form facts, preferences, corrections, themes, projects, notes.    |
| `memory_sources`        | Durable + meta    | Per-source change-detection metadata (Drive truth, diary, rollups).    |
| `widget_snapshots`      | Operational       | Last-known compact widget state for the startup-context bundle.        |

Backing services (`apps/backend/src/services/memory/`):

- `ConversationService` — append, summarise, list, prune.
- `MemoryStoreService` — CRUD + keyword/recency/salience retrieval.
- `MemoryExtractionService` — opportunistic LLM extraction after
  every assistant reply (regex fallback when no LLM key).
- `WidgetSnapshotService` — last-known per-widget snapshots.
- `DriveTruthSyncService` — incremental sync of the truth-objective,
  truth-subjective, and diary folders. Skips files whose Drive
  `modifiedTime` matches the stored `memory_sources` row.
- `GmailMemorySyncService` — reads recent Gmail messages through the
  existing Google OAuth grant, extracts plain-text body content, and
  indexes capped local memory records with source attribution. It
  never writes back to Gmail and audit logs metadata only.
- `StartupContextService` — assembles the boot bundle returned by
  `GET /api/context/startup`.
- `PersonalContextBootstrapService` — starts an early-session sync
  for Gmail plus Drive truth/diary, keeps per-source readiness, and
  lets chat wait briefly for the first pass without blocking
  indefinitely on slow connectors.

### Wasif-first transparency principle

Per ADR-0021 §1 and root `CLAUDE.md` §16:

> Nothing in Wasif's own personal context is treated as private
> *from Wasif*. Waz may expose, summarize, quote, reason over,
> and apply Wasif's own information when it improves the answer.

The Sensitive layer above still gates **outbound** flows (email
sends, public posts, third-party uploads). It does **not** gate
the *inbound* retrieval Waz performs on Wasif's behalf in his
own personal dashboard.

### Retrieval policy

Blended keyword + recency + salience + **semantic similarity**
([ADR-0023](../adr/0023-semantic-memory-retrieval.md)). The chat
service caps durable-memory injection at 12 records per turn and
8 prior messages per turn (env-configurable via
`WAZ_MEMORY_MAX_*`).

Direct personal-context questions are treated as memory lookups
before they are treated as generic chat. Name and relationship
queries must preserve short entity tokens (for example two- or
three-letter names) so diary- and relationship-derived records can
be retrieved for prompts like "Who is [name]?". If no memory record
matches a personal-context question and any required personal source
is still loading, not connected, scope-missing, not configured,
partial, or failed, Waz must return a diagnostic context state
instead of answering from generic model knowledge or implying the
fact is absent. "I don't know" is only valid after Waz can say which
indexed sources were checked and that the relevant fact was not
present.

Embeddings are produced by `OpenAiEmbeddingProvider`
(`text-embedding-3-small` by default; 1536-d) and stored in the
`memory_embeddings` table with `ON DELETE CASCADE` against
`memory_records`. Every `MemoryStoreService.upsert()` enqueues a
fire-and-forget embedding refresh; the chat path calls
`retrieveWithSemantics()` which embeds the user's prompt and adds
a cosine-similarity term (weight default 50) to the blended
score.

When embeddings are disabled (`WAZ_MEMORY_EMBEDDINGS=false`),
retrieval falls back to the pre-ADR-0023 lexical-only path. The
seam is `MemoryStoreService.retrieve*()` — a future ADR can swap
the storage layer (sqlite-vec, pgvector, external vector DB)
without touching callers.

### Scheduled memory tasks (ADR-0024)

Three opt-in in-process intervals owned by `MemoryScheduler`:

- **Drive truth/diary sync** — re-runs
  `DriveTruthSyncService.sync()` on a configurable cadence
  (`WAZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES`, default `0`). Read-
  only against Drive (same scope ADR-0004 already authorised),
  uses `(fileId, modifiedTime)` for change detection.
  The same sync is also part of the startup personal-context
  bootstrap. Missing Google auth, missing scopes, a wrong connected
  Google account, or missing `WAZ_DRIVE_*_FOLDER_ID` values must be
  represented in context readiness; chat must not degrade into a
  generic "no personal context" answer while those sources are empty
  or unavailable.
- **Episodic → durable rollup** — heuristic scan of the most
  recent user messages across sessions; phrases recurring in
  `minDistinctSessions` distinct chat sessions inside
  `windowDays` are promoted to durable `theme` records via the
  stable key `theme.<slug>`. Idempotent — a repeat pass refreshes
  the existing row instead of duplicating it. Trigger:
  `WAZ_MEMORY_ROLLUP_INTERVAL_MINUTES` or
  `POST /api/memory/rollup`.
- **Rolling session summary** — LLM-driven (fallback: trivial)
  refresh of `conversation_sessions.summary`. The chat service
  fires this every Nth message of a session
  (`WAZ_MEMORY_SUMMARY_REFRESH_EVERY`, default 4); the scheduler
  can additionally walk active sessions on a slow interval.

Every scheduled pass emits a `waz.memory.scheduler.tick` audit
entry. The scheduler is the *only* authorised auto-running
background worker (root `CLAUDE.md` §12).

## Anti-patterns (forbidden)

- Treating Episodic memory as an "everything we saw, forever"
  archive.
- Promoting Episodic into Durable automatically based on LLM
  judgment without an explicit policy.
- Hydrating LLM prompts with Sensitive memory by default.
- Caching Sensitive memory anywhere outside its layer's storage.

## Open questions

- Persistence layer per memory layer. Foundation slice covered by
  ADR-0021 + ADR-0023; Postgres / vector-DB migration still open.
- Cross-device synchronization model.
- Multi-replica deployment (the ADR-0024 scheduler is in-process;
  a second backend instance would over-schedule).
