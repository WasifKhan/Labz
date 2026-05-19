# ADR-0035 — Unified `MemoryTask` interface; 5 scheduled memory tasks

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect (authorized in-session by Labeeb)
- **Extends:** [ADR-0024](./0024-scheduled-memory-tasks.md) §"Decision" — the
  scheduler grows from 3 tasks (`drive-sync`, `rollup`,
  `session-summary`) to 5 (`drive-sync`, `gmail-sync`, `rollup`,
  `summarizer`, `embed-backfill`). The §"Open follow-ups"
  cross-process-scheduling note is unchanged.
- **Reaffirms:** [ADR-0028](./0028-full-google-corpus-memory-indexing.md) (Gmail
  corpus boundary, incremental change detection) and
  [ADR-0023](./0023-semantic-memory-retrieval.md) (embedding model
  + retrieval seam).

## Context

ADR-0024 authorised a small in-process scheduler with three
hard-coded tasks (`drive-sync`, `rollup`, `session-summary`). Two
adjacent memory services have since landed but stayed off the
scheduler:

- `GmailMemorySyncService` (`services/memory/gmail-sync.ts`) is
  the read-only Gmail counterpart to `DriveTruthSyncService`. It
  paginates Gmail messages under the existing
  [ADR-0009](./0009-google-comprehensive-mutation.md) §1 read
  scope, dedupes per message id via
  `MemoryStoreService.getSource(...)`, and writes
  `memory_records` chunks locally. It is operator-triggered today
  (`POST /api/memory/sync-gmail`) but Labeeb is forced to manually
  refresh, the same brittleness ADR-0024 §"Context" called out
  for Drive.
- `EmbeddingBackfillService` (`services/memory/embed-backfill.ts`,
  authorised by [ADR-0023](./0023-semantic-memory-retrieval.md))
  is a local-only pass that calls
  `MemoryStoreService.ensureEmbedding(id)` for every
  `memory_records` row missing a vector under the current
  embedding model. The route `POST /api/memory/embed-backfill`
  exists but, like the others, is operator-triggered.

These two surfaces are structurally identical to the existing three
scheduled tasks — a single async entry point, an audit-friendly
output object, an opt-in env-var interval, lifecycle-bound to the
Fastify server, no external mutation. Keeping them off-scheduler
exists only because ADR-0024 hard-coded the three constructor
parameters of `MemoryScheduler`.

Labeeb decided in-session (2026-05-16) that:

1. The scheduler should be refactored to take a uniform list of
   tasks rather than three named constructor positions.
2. `gmail-sync` and `embed-backfill` should be schedulable on the
   same opt-in `LABZ_MEMORY_<NAME>_INTERVAL_MINUTES` model.
3. The "auto-running background workers" §12 carve-out should be
   updated to reflect the new task count, without widening what
   counts as a permitted scheduled task.

This ADR records that decision and pins the safety envelope around
the two new scheduled surfaces.

## Decision

### 1. Unified `MemoryTask` interface

The scheduler is refactored behind a single purely structural
interface:

```ts
interface MemoryTask {
  /** Stable, lowercase, hyphenated id (audit target suffix). */
  readonly name: string;
  /** Env var that controls cadence; default `0` = disabled. */
  readonly intervalEnvKey: string;
  /** One pass. Returns metadata; never throws on per-record errors. */
  run(ctx: MemoryTaskContext): Promise<MemoryTaskOutcome>;
}
```

`MemoryTaskContext` carries the audit log handle, the
`BackgroundLogger`, and the wall-clock start. `MemoryTaskOutcome` is
a free-form metadata bag (counts, latency, partial-failure markers)
that the scheduler folds into the existing
`labz.memory.scheduler.tick` audit detail. **Content** never appears
in the outcome — only counts, ids, error categories.

The five concrete tasks in the registry, in scheduling order:

| `name`           | Service                       | Cadence env var                                | Default (min) |
|------------------|-------------------------------|------------------------------------------------|---------------|
| `drive-sync`     | `DriveTruthSyncService`       | `LABZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES`       | `0`           |
| `gmail-sync`     | `GmailMemorySyncService`      | `LABZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES`       | `0`           |
| `rollup`         | `MemoryRollupService`         | `LABZ_MEMORY_ROLLUP_INTERVAL_MINUTES`           | `0`           |
| `summarizer`     | `SessionSummarizerService`    | `LABZ_MEMORY_SUMMARY_INTERVAL_MINUTES`          | `0`           |
| `embed-backfill` | `EmbeddingBackfillService`    | `LABZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES`   | `0`           |

The existing env var names from ADR-0024 are preserved verbatim for
the three original tasks. The two new tasks default to `0` (disabled
until the operator opts in), matching ADR-0024 §"Context" rule
"Default-off … production deploys override the defaults explicitly."
A different default was considered (see Alternatives) and rejected.

Existing lifecycle expectations are reaffirmed and apply to every
registered task without exception:

- **Opt-in.** A task whose `intervalEnvKey` resolves to `0` (or
  unset) is never scheduled.
- **Lifecycle bound.** `MemoryScheduler.start()` is called once
  after the Fastify server starts; `MemoryScheduler.stop()` is
  registered on Fastify's `onClose` hook. No timer outlives the
  server.
- **Non-overlapping.** A long-running task pass never spawns a
  second pass while the first is in-flight. Skips are audited.
- **Audit on every tick.** Every successful pass and every failure
  appends a `labz.memory.scheduler.tick` entry with the task name in
  the audit target and the outcome metadata in `detail`. Content
  is never logged.
- **Idempotent boot.** `start()` is a no-op after the first call
  and after `stop()`.

### 2. Scheduling `gmail-sync` — read-pressure rationale

This is the load-bearing safety section. `gmail-sync` is the only
new task that touches a third-party API; `embed-backfill` is local-
only and is justified separately in §3.

**Scope.** `gmail-sync` reads Gmail via the existing ADR-0009 §1
`gmail.modify` scope (under which `gmail.send` is subsumed). No new
scope is requested; no new credentials are introduced; no Gmail
mutation is performed. The service path that is scheduled is
`GmailMemorySyncService.sync()`, which currently calls
`google.listGmailMessagesForMemory(Number.POSITIVE_INFINITY)` and
writes only into local SQLite (`memory_records`, `memory_sources`).

**Incremental dedupe.** ADR-0028 authorised the broad Gmail corpus
boundary and the incremental change-detection invariant: the service
keys per `message.id`, compares the stored `externalModifiedAt`
against the incoming `receivedAt`, and skips unchanged messages. On
a steady-state mailbox the per-tick work is dominated by message-
list pagination plus per-new-message detail fetches — not by re-
processing the whole inbox.

**Recommended cadence and per-tick volume.** The default is `0`
(disabled). When the operator opts in, the recommended interval is
**`60` minutes** for the local-first deploy fixed by ADR-0002.
Justification:

- A 60-minute pass picks up new mail at acceptable freshness for
  Labz's startup-context bundle (ADR-0021) and the chat retrieval
  surface, without competing with operator-triggered syncs.
- Expected steady-state per-tick volume is `(new + modified)`
  messages in the prior 60 minutes. For Labeeb's mailbox this is
  empirically O(10s) of messages per hour, well under Gmail's
  per-user quota even in the worst-case "all new" scenario
  (250 quota units per user per second; a message list + detail
  fetch costs ~5 + 5 units per message; 10s of messages per hour
  is ~0.05 units/s amortised). The first non-incremental pass on
  a cold local DB is the expensive case and is what the existing
  operator-triggered `POST /api/memory/sync-gmail` is designed
  for — operators should perform the initial backfill manually
  before flipping the scheduler on, or accept that the first
  scheduled pass may take longer than subsequent ones.
- The scheduler's non-overlap guard prevents pile-up: if a tick
  exceeds the interval, the next tick is skipped and audited.

**Quota safety stance.** This ADR does **not** authorise the
scheduler to back off, throttle, or retry on quota errors beyond
what `GmailMemorySyncService` already does (partial-failure counts
on per-message detail fetches). A quota error surfaces as a
`labz.memory.scheduler.tick` entry with `outcome: "failure"` and is
visible in the inspection surface. Adaptive backoff is an open
follow-up, not a precondition.

**ADR-0028 interaction.** The scheduled task uses the same
`listGmailMessagesForMemory` path that the operator-triggered route
uses, so the ADR-0028 invariants apply unchanged: full message
bodies are fetched, Spam and Trash are included, attachments are
not downloaded, and audit entries never contain raw email content.
Scheduling does not widen any of these boundaries — it only
replaces "Labeeb clicks sync" with "a timer calls the same method."

### 3. Scheduling `embed-backfill` — local-only justification

`embed-backfill` is a **local-only** pass:

- It reads `memory_records` rows from local SQLite and writes
  embedding vectors back to the same store. No third-party API is
  contacted from inside the task body — except indirectly via the
  configured embedding provider (today
  `OpenAiEmbeddingProvider`, ADR-0023). That provider is the same
  one used by `MemoryStoreService.ensureEmbedding()` when called
  from any other path; the scheduled task adds no new transport, no
  new endpoint, and no new auth surface.
- The model and dimension are read from
  `MemoryStoreService.embeddingConfig()`. When that returns
  `enabled: false` (no embedding provider configured), the task is
  a no-op — it returns zeroes and does not contact any provider.
- The pass is bounded (default `limit = 200` rows per call,
  matching the existing route). The scheduler does not run a single
  task instance unbounded; backfilling the entire corpus takes
  multiple ticks by design.

The LLM-provider dependency is identical to the existing
operator-triggered route — this ADR does not introduce a new
embedding consumer, model, or dimension. Adding a new embedding
model, or a non-OpenAI provider, still requires its own ADR
(ADR-0023 §"Open follow-ups").

### 4. Hard invariants preserved

This ADR explicitly does **not** weaken any rule from root
`CLAUDE.md` §5 or §12. In particular:

- **No scheduled task mutates external state.** `gmail-sync` is
  read-only against Gmail; `embed-backfill` is local-only.
  `drive-sync`, `rollup`, and `summarizer` retain their ADR-0024
  posture (Drive read-only, the latter two local-only). A task
  that performs a Gmail send, a Drive permission change, a
  Calendar mutation, a Docs edit, or a Contacts CRUD is **not** a
  `MemoryTask` and must not be registered with `MemoryScheduler`.
  Such a worker would require a fresh ADR amending §12.
- **No new OAuth scope.** `gmail-sync` reuses ADR-0009 §1.
  `drive-sync` reuses ADR-0009 §1 under the ADR-0028 corpus
  boundary. The other three tasks consume no third-party scope.
- **No cross-host reads.** Every scheduled task either talks to
  Google's API (the existing authorised host) or to local SQLite.
  Adding a task that reads any other third-party host is a §6
  / §12 violation and requires a new ADR.
- **Audit invariants unchanged.** Every tick appends
  `labz.memory.scheduler.tick`; content is never logged; the
  `inFlight` skip is logged with `outcome: "denied"` and
  `reason: "in-flight"` as today.
- **Lifecycle invariants unchanged.** The scheduler is in-process,
  bound to `onClose`, and is still the only auto-running background
  worker authorised by ADR-0024 + this ADR.

### 5. Routes

The existing operator-triggered routes
(`POST /api/memory/sync-drive`, `POST /api/memory/sync-gmail`,
`POST /api/memory/rollup`, `POST /api/memory/sessions/:id/summarize`,
`POST /api/memory/embed-backfill`) are unchanged. The scheduler
calls the same service methods that those routes call; nothing
about per-route permissioning or audit shape changes.

## Consequences

### Updates required alongside this ADR

- **Root `CLAUDE.md` §12.** The affirmative-authorization bullet
  for ADR-0024 is updated to reflect 5 scheduled tasks, list the
  two new tasks by name, restate that none of them mutate external
  state, and reaffirm that adding a sixth task (or any task that
  mutates external state) requires a new ADR. The "only auto-
  running background worker authorised so far" framing is
  preserved — there is still exactly one scheduler in the system,
  it just registers more `MemoryTask` records.
- **`apps/backend/CLAUDE.md`** §"Allowed responsibilities" — the
  "in-process scheduler for the memory background tasks authorized
  by ADR-0024 — the ONLY auto-running background worker authorized
  so far" bullet is updated to cite ADR-0024 + ADR-0035 and the new
  task count.
- **`docs/memory/memory-architecture.md`** — scheduled-tasks
  section grows to 5 entries with the per-task safety stance
  (read-only / local-only) called out for each.
- **`.env.example`** — add
  `LABZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES` and
  `LABZ_MEMORY_EMBED_BACKFILL_INTERVAL_MINUTES`, both default `0`.
- **ADR-0024.** Add a header line
  `Extended-by: ADR-0035` so cross-references stay symmetric.

### What gets harder

- The constructor signature of `MemoryScheduler` changes from
  positional services to a `MemoryTask[]` registry. Every test that
  constructed the scheduler directly migrates to the new shape.
  Mitigation: ADR-0024-era tests already mock the per-service
  surfaces; the migration is mechanical.
- A future scheduled task that *looks* like a `MemoryTask` but in
  fact mutates external state is now structurally easier to
  register. Mitigation: the §4 invariants above and the matching
  scoped-CLAUDE.md note are the human-audit guard; a code-review
  reviewer must reject any `MemoryTask` whose `run()` calls into
  a known mutation surface.

### What gets easier

- Adding a sixth scheduled task that respects the §4 invariants
  (e.g., a future per-session episodic decay pass) requires no
  change to `MemoryScheduler`. It is a one-file registry change
  plus an env-var entry. The ADR cost is unchanged.
- Per-task ownership in test files mirrors the registry, instead
  of being threaded through the scheduler's constructor.

### Risk

- **Low-medium.** The two new surfaces being scheduled are
  already-merged code paths. The new risk surface is the registry
  refactor itself (a `MemoryTask` mis-wiring could cause a no-op
  scheduler, or a duplicate pass). Mitigation: the existing
  `test/adr-0024-*.test.ts` suite (operator-triggered tests for
  each underlying service) keeps the per-service contract; new
  scheduler tests cover task registration, opt-in behaviour, and
  the `onClose` lifecycle.

## Alternatives considered

- **Default the two new tasks to a recommended non-zero interval
  (e.g., 60 min for `gmail-sync`, daily for `embed-backfill`).**
  Rejected. ADR-0024's "default-off, operator opts in" stance is
  load-bearing: an opt-in default makes it impossible for a fresh
  clone or a misconfigured deploy to spontaneously start hitting
  Gmail. The recommended cadence is documented; the default stays
  `0`.
- **Keep three positional tasks and add the new two as separate
  ad-hoc constructor params.** Rejected. That is the structural
  source of the current friction and would compound on the next
  task.
- **Move the scheduler to a real background runtime (cron,
  queue).** Out of scope; ADR-0024's "in-process,
  lifecycle-bounded" stance is retained. Cross-process scheduling
  remains the open follow-up named in ADR-0024 §"Open follow-ups".
- **Run `gmail-sync` on every chat call.** Rejected for the same
  reason ADR-0024 rejected it for Drive — latency on a multi-page
  Gmail pass is too high to sit on the chat critical path.
- **Authorise `gmail-sync` to also mutate Gmail (mark-as-read,
  apply labels, etc.) on a schedule.** Rejected. That widens §12
  and is explicitly out of this ADR's scope. Any such mutation
  remains operator-triggered and routes through the existing
  approval gates.

## Open follow-ups

- Adaptive backoff for `gmail-sync` on quota errors.
- A per-task "last-run" surface in `/api/memory/status` so the
  inspection UI can show drift between configured cadence and
  actual ticks (today, drift is only visible by grepping audit
  entries).
- Cross-process scheduling — still deferred per ADR-0024.
