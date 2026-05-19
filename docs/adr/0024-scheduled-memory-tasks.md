# ADR-0024 — Scheduled memory tasks (prioritized Drive sync, episodic rollup, session summary)

- **Status:** Accepted
- **Date:** 2026-05-15
- **Owner:** product-architect
- **Extends:** [ADR-0021](./0021-persistent-memory-and-labeeb-transparency.md) §"Open follow-ups"
- **Extended-by:** [ADR-0035](./0035-scheduled-memory-tasks-unified.md) — registry refactor; `gmail-sync` + `embed-backfill` added (5 tasks total).

## Context

ADR-0021 left three concrete follow-ups unfinished:

1. **Background scheduler for Drive memory sync.** The route
   `POST /api/memory/sync-drive` works, but operator-triggered
   sync is brittle — Labeeb has to remember to refresh memory.
2. **Episodic → durable rollup.** A theme that recurs across chat
   sessions never becomes a durable `theme` record unless the
   LLM-extractor caught it on a specific turn.
3. **Per-session rolling summary.** `conversation_sessions.summary`
   exists and is read by the chat service into the prompt, but no
   service writes it — it stays empty.

All three sit on existing seams that ADR-0021 deliberately exposed
(`DriveTruthSyncService.sync()`, `MemoryStoreService.upsert()`,
`ConversationService.updateSummary()`).

Three constraints from existing rules:

- Root CLAUDE.md §12 blocks "auto-running background workers that
  take external actions" without explicit authorisation. The Drive
  memory sync is read-only against Drive (no writes back to Labeeb's
  files), but it does make external API calls. This ADR is the
  explicit authorisation. ADR-0028 defines the current Drive memory
  boundary as a hardcoded priority set rather than all readable
  Drive files.
- The §6 anti-invention rule says "Do not assume … background-
  execution runtime"; ADR-0001 deferred the choice. The scheduler
  here is intentionally minimal — in-process `setInterval` inside
  the existing Fastify backend, lifecycle-bound to the server's
  `onClose` hook. It is not a generic background runtime; it is
  three specific tasks with hard-coded entry points.
- Default-off: every interval is `0` by default. The operator
  enables each task individually via env var. Production deploys
  override the defaults explicitly.

## Decision

### 1. In-process scheduler

New `apps/backend/src/services/memory/scheduler.ts` —
`MemoryScheduler`:

- Constructor takes the three target services
  (`DriveTruthSyncService`, `RollupService`, `SessionSummarizerService`)
  plus a logger and audit log.
- `start()` schedules every interval whose configured value > 0.
- `stop()` clears every timer; called from Fastify's `onClose` hook.
- Each task wraps its body in a guard that prevents overlapping
  passes (a long Drive sync never spawns a second one while the
  first is still running).
- Every successful and failed pass appends an audit entry — never
  the content, only metadata (records touched, errors, latency).
- A short startup delay (default 5 s) ensures the server is fully
  booted before the first pass.

### 2. Prioritized Drive sync — scheduled

- `LABZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES` — default `0` (disabled).
  Recommended `360` (6 hours) in prod.
- `LABZ_MEMORY_DRIVE_SYNC_AT_BOOT` — default `false`. When `true`,
  the first pass runs after the startup delay regardless of
  interval.
- Reuses the existing `DriveTruthSyncService.sync()` which already
  audit-logs each source pass. Under ADR-0028, that service indexes
  only the prioritized Drive paths/files and ignores every other
  Drive folder/file. The scheduler adds one
  wrapper entry per run (`labz.memory.drive-sync.scheduled`).

This is read-only against Drive (using the current Drive scope
authorized by ADR-0009 and the corpus boundary authorized by
ADR-0028) and writes only into local SQLite. Root CLAUDE.md §12 is
explicitly amended to authorise this single scheduled surface; no
other auto-running background worker is authorised.

### 3. Episodic → durable rollup

New `apps/backend/src/services/memory/rollup.ts` — `RollupService`:

- Scans the most recent N user messages across all sessions
  (default 500; window default 14 days).
- Extracts normalised phrase tokens (lowercased, stopwords
  filtered, length 3+).
- Treats a `(phrase, kind)` tuple as a candidate `theme` when it
  appears in **distinct sessions** ≥ 3 times.
- For each candidate that does not yet have a `memory_records` row
  with `key = "theme.<slug>"`, the service upserts one with:
  - `kind = "theme"`, `source = "inferred"`,
  - `content` = the most recent user message containing the
    phrase, trimmed to `LABZ_MEMORY_MAX_RECORD_CHARS`,
  - `salience` = `LABZ_MEMORY_ROLLUP_SALIENCE` (default 55),
  - `sourceLabel = "rollup · <phrase> ×<count>"`.
- A subsequent pass that finds the same `(phrase)` upserts the
  same row (idempotent via the stable key), refreshing
  `updated_at` and bumping `salience` capped at 80.
- Scheduled by default every 30 minutes when the interval is
  non-zero. Triggered ad-hoc by `POST /api/memory/rollup`.

This is a heuristic rollup, not an LLM call. The heuristic catches
the obvious recurring-theme case (Labeeb keeps mentioning "Aiza
launch", "Toronto move", "interview prep") that lexical retrieval
already supports; the embeddings layer from ADR-0023 closes the
paraphrase gap.

### 4. Rolling session summary

New `apps/backend/src/services/memory/summarizer.ts` —
`SessionSummarizerService`:

- `refresh(sessionId)` reads the last N messages in the session,
  asks the LLM for a 2–4 sentence rolling summary, then calls
  `ConversationService.updateSummary(sessionId, summary)`.
- The summary is intentionally short (≤
  `LABZ_MEMORY_MAX_SESSION_SUMMARY_CHARS` chars) — it goes into the
  prompt on every subsequent chat call.
- A no-LLM fallback writes a trivial "Last activity: <ISO> · N
  turns" line so the field is never empty once a session has
  activity.
- Triggered by `ChatService.send()` after the assistant reply
  (every `LABZ_MEMORY_SUMMARY_REFRESH_EVERY` messages, default 4).
  Failure is logged + audited but never propagated.
- Also runnable on a slow interval scheduler for active sessions
  (`LABZ_MEMORY_SUMMARY_INTERVAL_MINUTES`, default `0` = disabled).

### 5. Permissions

Three new low-risk action classes:

- `labz.memory.rollup` — run a rollup pass.
- `labz.memory.session.summarize` — refresh a session summary.
- `labz.memory.scheduler.tick` — a marker class for scheduled-task
  audit entries so the timeline is greppable.

### 6. Routes

- `POST /api/memory/rollup` — operator-triggered rollup.
- `POST /api/memory/sessions/:id/summarize` — operator-triggered
  summary refresh for one session.

The existing `POST /api/memory/sync-drive` route is unchanged.

## Consequences

**Durable wins:**

- Memory stays fresh without operator intervention — prioritized
  Drive content reflects the selected files visible to Labeeb's connected account;
  session summaries reflect the active conversation; recurring
  themes get durable records without waiting for a perfect chat
  turn.
- The chat prompt is now genuinely incremental: a long session
  benefits from a rolling summary instead of either truncating
  history or growing the prompt unboundedly.
- The scheduler is small enough to reason about (three intervals,
  one stop hook, audit logging on every tick). A future runtime
  ADR can replace it with a real background worker without
  changing callers.

**Downsides:**

- Adds an in-process scheduler. The lifecycle is bounded by the
  Fastify server, so a deploy with multiple replicas would over-
  schedule. The local-first deploy fixed by ADR-0002 has one
  process, so this is not a real risk today; documented as a
  follow-up.
- LLM-driven summary adds one additional API call per N messages
  per session. Capped by `LABZ_MEMORY_SUMMARY_REFRESH_EVERY` and
  disabled entirely when the LLM is unconfigured.
- The rollup heuristic is intentionally crude. It will fire false
  positives ("the the the") if stopword filtering misses something
  — this is why rollup records carry `source = "inferred"` and the
  inspection surface is first-class.

**Docs updated alongside this ADR:**

- Root `CLAUDE.md` §12 — explicit affirmative authorization for
  scheduled read-only Drive sync.
- `docs/memory/memory-architecture.md` — scheduled-tasks section.
- `.env.example` — new env vars.

## Alternatives considered

- **External cron / queue.** Out of scope until the runtime
  background-execution ADR lands. Three short intervals do not
  justify a queue dependency.
- **Run Drive sync on every chat call.** Rejected — Drive latency
  on a multi-folder pass can be > 1 s; chat must stay snappy.
- **Promote every LLM-extracted candidate to a durable record.**
  Rejected — false-positive rate at extraction time is already too
  high for that; the rollup requires multi-session recurrence,
  which is a sharper signal.
- **Rely on the LLM to manage its own conversation summary.**
  Rejected — the summary is a system-of-record artifact (it goes
  into the startup-context bundle), and we already pay for the
  LLM call separately for chat. A dedicated summary call gives
  us a deterministic, parseable output to persist.

## Open follow-ups

- Cross-process scheduling once there is more than one backend
  replica.
- Embedding-based rollup (group near-paraphrases together) once
  ADR-0023 embeddings are populated everywhere.
- Persisting per-session summary versions so an operator can audit
  how the summary drifted.
