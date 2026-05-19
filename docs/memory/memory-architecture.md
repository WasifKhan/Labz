# Memory Architecture

Labz separates memory into four conceptual **layers** based on what
the data is *for*. Each record also carries a **data class** (see
[`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md))
that governs storage, access, and retention. Layer and data class are
independent dimensions.

## Layers

### Durable memory

Stable facts about Labeeb and his world.

- Preferences (what he wants and how he wants it).
- Policies (the standing rules he has set for Labz).
- Goals (long-running objectives).
- Relationships (people who matter, how they relate).
- Recurring patterns (routines, weekly rhythms).
- Long-term projects.
- Identity doctrine: Labz is AI Labeeb, "Labz" is the casual name for AI
  Labeeb, and real Labeeb is the human authority (ADR-0031).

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
  Labeeb.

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
5. **Inspection is a feature.** Labeeb must be able to see what's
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

[ADR-0021](../adr/0021-persistent-memory-and-labeeb-transparency.md)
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
- `DriveTruthSyncService` — prioritized Google Drive memory sync
  ([ADR-0028](../adr/0028-full-google-corpus-memory-indexing.md)).
  It lists non-trashed Drive entries with parent ids, filters them
  to the hardcoded priority paths, fetches full text for every
  selected text/export-supported file, chunks long text into local
  memory records, and skips unchanged files whose Drive
  `modifiedTime` matches the stored `memory_sources` row. Diary,
  Belief System, and Long Term are the core tier: full chunks get
  salience `100`, and when the LLM provider is configured Labz also
  writes a dense durable digest for each core source. Non-selected
  Drive folders/files are ignored.
- `GmailMemorySyncService` — full Gmail corpus sync (ADR-0028).
  It paginates through all visible Gmail messages, fetches full
  message detail, and chunks body content into local memory records
  with source attribution. It never writes back to Gmail and audit
  logs metadata only.
- `StartupContextService` — assembles the boot bundle returned by
  `GET /api/context/startup`.
- `PersonalContextBootstrapService` — starts an early-session sync
  for Gmail plus prioritized Drive memory, keeps per-source readiness, and
  makes backend readiness wait for the first pass so Labz does not
  enter the command center before Google-backed context is either
  indexed or represented as a typed unavailable state. Chat may
  still wait briefly when a later manual/scheduled sync is in
  flight, but it does not re-run the full Google bootstrap on every
  turn; explicit `/api/context/sync` and scheduled Drive sync own
  refreshes after boot.

Frontend live-session state is separate from this durable store.
The main widget's visible chat log, active Focus Panel selection,
voice/listening/speaking/thinking flags, loading/error flags, and
in-flight tool-call state are disposable. A browser refresh, app
reopen, or frontend restart initializes those surfaces from scratch:
no `sessionId` is read from browser storage, stale `#focus=...`
state is cleared before React mounts, and live API calls are issued
with browser caching disabled. Persistent conversation rows,
memory records, preferences, and intentional history surfaces remain
available through their explicit APIs.

### Labeeb-first transparency principle

Per ADR-0021 §1 and root `CLAUDE.md` §16:

> Nothing in Labeeb's own personal context is treated as private
> *from Labeeb*. Labz may expose, summarize, quote, reason over,
> and apply Labeeb's own information when it improves the answer.

The Sensitive layer above still gates **outbound** flows (email
sends, public posts, third-party uploads). It does **not** gate
the *inbound* retrieval Labz performs on Labeeb's behalf in his
own personal dashboard.

### Retrieval policy

Blended keyword + recency + salience + **semantic similarity**
([ADR-0023](../adr/0023-semantic-memory-retrieval.md)). The chat
service caps durable-memory injection at 12 records per turn and
8 prior messages per turn (env-configurable via
`LABZ_MEMORY_MAX_*`).

Direct personal-context questions are treated as memory lookups
before they are treated as generic chat. Name and relationship
queries must preserve short entity tokens (for example two- or
three-letter names) so diary- and relationship-derived records can
be retrieved for prompts like "Who is [name]?". If no memory record
matches a personal-context question and any required personal source
is still loading, not connected, scope-missing, not configured,
partial, or failed, Labz must return a diagnostic context state
instead of answering from generic model knowledge or implying the
fact is absent. "I don't know" is only valid after Labz can say which
indexed sources were checked and that the relevant fact was not
present.

ADR-0031 extends direct personal-context semantics to shared identity
phrasing. Questions like "Where did we go to high school?", "What are
our priorities?", "What were we working on yesterday?", and "What do
we know about Mia?" are Labeeb-memory lookups. When a fact is present,
Labz may answer naturally as AI Labeeb ("we went to X"). When it is not
loaded, Labz preserves the identity frame: "I don't have that memory
loaded yet" plus the unavailable source or checked-source detail,
never "I don't know your personal information."

Embeddings are produced by `OpenAiEmbeddingProvider`
(`text-embedding-3-small` by default; 1536-d) and stored in the
`memory_embeddings` table with `ON DELETE CASCADE` against
`memory_records`. Every `MemoryStoreService.upsert()` enqueues a
fire-and-forget embedding refresh; the chat path calls
`retrieveWithSemantics()` which embeds the user's prompt and adds
a cosine-similarity term (weight default 50) to the blended
score.

When embeddings are disabled (`LABZ_MEMORY_EMBEDDINGS=false`),
retrieval falls back to the pre-ADR-0023 lexical-only path. The
seam is `MemoryStoreService.retrieve*()` — a future ADR can swap
the storage layer (sqlite-vec, pgvector, external vector DB)
without touching callers.

### Scheduled memory tasks (ADR-0024, ADR-0035)

Five opt-in in-process tasks owned by `MemoryScheduler` and exposed
through the uniform `MemoryTask` interface (ADR-0035). All default
to `INTERVAL_MINUTES=0` (disabled) and never mutate external state:

- **`drive-sync`** — re-runs `DriveTruthSyncService.sync()` on a
  configurable cadence (`LABZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES`).
  Read-only against Drive (using the current Drive scope from
  ADR-0009 and the priority boundary from ADR-0028), uses
  `(fileId, modifiedTime)` for change detection. The same sync is
  also part of the startup personal-context bootstrap. Missing
  Google auth, missing scopes, a wrong connected Google account, or
  an empty/unavailable priority set must be represented in context
  readiness; chat must not degrade into a generic "no personal
  context" answer while those sources are empty or unavailable.
- **`gmail-sync`** — re-runs `GmailMemorySyncService.sync()` on a
  configurable cadence (`LABZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES`).
  Read-only against Gmail under the existing ADR-0009 §1 scope; no
  new scope or credential. Incremental dedupe per `(message.id,
  receivedAt)` against ADR-0028's corpus boundary.
- **`rollup`** — heuristic scan of the most recent user messages
  across sessions; phrases recurring in `minDistinctSessions`
  distinct chat sessions inside `windowDays` are promoted to
  durable `theme` records via the stable key `theme.<slug>`.
  Idempotent — a repeat pass refreshes the existing row instead of
  duplicating it. Local-only. Trigger:
  `LABZ_MEMORY_ROLLUP_INTERVAL_MINUTES` or
  `POST /api/memory/rollup`.
- **`summarizer`** — LLM-driven (fallback: trivial) refresh of
  `conversation_sessions.summary`. The chat service fires this
  every Nth message of a session
  (`LABZ_MEMORY_SUMMARY_REFRESH_EVERY`, default 4); the scheduler
  can additionally walk active sessions on a slow interval
  (`LABZ_MEMORY_SUMMARY_INTERVAL_MINUTES`). Local-only persistence;
  LLM call routes through the existing `LlmProvider` seam.
- **`embed-backfill`** — bounded local pass that calls
  `MemoryStoreService.ensureEmbedding(id)` for every row missing a
  vector under the current embedding model
  (`LABZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES`). Local-only;
  embedding HTTP call routes through the ADR-0023
  `OpenAiEmbeddingProvider` — the same path the operator-triggered
  route uses. No-op when embeddings are disabled.

Every scheduled pass emits a `labz.memory.scheduler.tick` audit
entry. The scheduler is the *only* authorised auto-running
background worker (root `CLAUDE.md` §12). Adding a sixth task — or
any task that mutates external state — requires a new ADR.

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
