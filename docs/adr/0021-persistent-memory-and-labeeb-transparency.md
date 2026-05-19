# ADR-0021 — Persistent multi-layer memory + Labeeb-first transparency

- **Status:** Accepted
- **Date:** 2026-05-15
- **Owner:** product-architect

## Context

Up to ADR-0020 Labz's only durable user-state surfaces were the
flat `user_preferences` key/value store (ADR-0015) and the per-
integration audit log. Chat history lived in process memory and
was lost on every restart. The `personal-context-memory` agent
spec already calls for layered memory (durable / episodic /
operational / sensitive); we had no actual storage behind it.

Two pressures forced this ADR:

1. **Continuity.** Labz is supposed to feel like a persistent
   personal AI — remembering what Labeeb said, instructed,
   corrected, or preferred across conversations and restarts.
   Without persistent memory, every reload is a fresh chatbot.

2. **Transparency vs. privacy posture.** Labz has exactly one user
   (Labeeb, per ADR-0007). Earlier drafts of the memory plan
   borrowed conventions from multi-tenant assistants — "redact
   sensitive memory before prompting", "ask consent before
   surfacing diary content" — which make sense in a SaaS but
   actively harm the single-user product. Labeeb is not a stranger
   to himself. The principle below is now load-bearing for every
   future memory write.

## Decision

Labz adds a persistent multi-layer memory subsystem with four new
tables and six new services, plus a single load-bearing transparency
principle.

### 1. Transparency principle (Labeeb-first)

> Nothing in Labeeb's own personal context is treated as private
> *from Labeeb*. Labz may expose, summarize, quote, reason over, and
> apply Labeeb's own information when it improves the answer.

Concretely:

- Memory retrieval does NOT filter records out of a chat prompt on
  the basis that they are "sensitive". Sensitivity is still
  tracked for **outbound** flows (sending email, posting publicly,
  uploading to third parties), but does not gate inbound use in
  Labeeb's own AI surface.
- Inspection / revocation surfaces are still first-class: Labeeb
  can list and delete any record. Audit entries are still written
  for every read and write.
- UI strings stop apologising for surfacing Labeeb's own data.
  Diary, truth folders, banking context, emails, calendar — all
  fair game on Labeeb's own dashboard.

The "outbound action" rules in root CLAUDE.md §5 and §12 are
unchanged. Sensitivity gating still applies to anything that
crosses the boundary to a third party.

### 2. Storage layers

Four new SQLite tables (DDL in `apps/backend/src/db/schema.ts`,
schema_version = 8):

| Table                   | Purpose                                              |
|-------------------------|------------------------------------------------------|
| `conversation_sessions` | One row per chat session; carries rolling summary    |
| `conversation_messages` | Append-only chat log; one-year retention by default  |
| `memory_records`        | Durable, source-attributed memory facts/preferences  |
| `memory_sources`        | Per-source change-detection metadata (Drive, diary)  |
| `widget_snapshots`      | Last-known glanceable widget state for startup boot  |

`user_preferences` (ADR-0015) remains separate — it is the flat
structured-preferences store for the small reserved-key set.
`memory_records` is the free-form, LLM-friendly counterpart.

### 3. Services

- `ConversationService` — append, summarise, list, prune. Retention
  defaults to 365 days; configurable via `LABZ_MEMORY_CONVERSATION_RETENTION_DAYS`.
- `MemoryStoreService` — CRUD + keyword/recency/salience retrieval
  for `memory_records` and `memory_sources`.
- `MemoryExtractionService` — opportunistic LLM-driven extraction
  after every assistant reply. Falls back to a regex extractor when
  the LLM is not configured. Failure never breaks the chat call.
- `WidgetSnapshotService` — compact per-widget state snapshots.
- `DriveTruthSyncService` — pulls files from Labeeb's truth-objective,
  truth-subjective, and diary folders; uses `(fileId, modifiedTime)`
  for change detection so unchanged files are skipped on subsequent
  passes; LLM-summarises changed files into `memory_records`.
- `StartupContextService` — assembles the bootstrap bundle the
  frontend fetches on every page load. Read-only across local
  SQLite; no Drive / Gmail / Calendar fetches live in this path.

### 4. Permissions catalog

Eight new action classes, all low-risk + no fresh approval:
`labz.memory.read`, `.write`, `.delete`, `.extract`, `.drive-sync`,
`labz.conversation.read`, `.write`, `labz.context.startup`,
`labz.widget.snapshot.write`. Audit entries record metadata only
(record count, kind, source, content-length) — never the content.

### 5. Wire-up

- `POST /api/chat` now threads `sessionId` (client-stable for the
  current live frontend instance only). The chat service appends the
  user turn, runs retrieval, injects memory + history +
  rolling-summary blocks into the system prompt, appends the
  assistant turn, and runs
  best-effort extraction. The response echoes the canonical
  `sessionId` and per-message ids.
- New routes: `GET /api/context/startup`, `GET /api/memory`,
  `PUT /api/memory`, `DELETE /api/memory/:id`,
  `POST /api/memory/sync-drive`, `GET /api/conversations`,
  `GET /api/conversations/:id`.
- The frontend calls `/api/context/startup` once on mount via
  `useStartupContext`. A small "Loading your context… / Loaded N
  memories · M recent conversations …" strip surfaces under the
  config banners.

### 6. Retrieval policy

Best-effort keyword + recency + salience. No embeddings — the
seam is small enough that a future ADR can swap in semantic
recall without changing callers. Default cap is 12 records and
8 prior turns per chat call, both configurable via env.

## Consequences

**Durable wins:**

- Reloads, restarts, and new sessions all keep Labeeb's
  preferences, corrections, instructions, and ongoing-thread
  context.
- Refreshing, reopening, or restarting the frontend does **not**
  visually resume a stale live chat thread. The persisted
  conversation log remains available through deliberate history /
  memory surfaces, but the main widget starts each app instance with
  no latched `sessionId` and an empty current-session chat log.
- Drive truth/diary content is honoured incrementally — no
  redundant LLM passes on unchanged files.
- The audit log records every memory read/write/delete so an
  accidental over-retrieve is debuggable.
- The "Labeeb is not a stranger to himself" principle eliminates
  whole classes of nuisance behaviour (refusing to quote a diary
  entry, hedging on a known fact) without weakening any §5/§12
  safety rule.

**Downsides:**

- Schema version bumps to 8; existing databases auto-migrate via
  the additive-only path in `db/index.ts`.
- Chat latency grows by one transactional `INSERT` per user turn
  and one per assistant turn. In practice ≤ 5 ms each on local
  SQLite; bounded.
- LLM-driven extraction is a second LLM call per turn (skipped
  when no API key). Off-path; never blocks the user-visible reply.
- The retrieval algorithm is intentionally simple. Edge cases
  (multi-turn pronoun resolution, semantic similarity) will be
  obvious gaps the next ADR can address.

**Docs updated alongside this ADR:**

- `docs/memory/memory-architecture.md` — new "Persistent memory
  storage (ADR-0021)" section.
- `CLAUDE.md` §4 (memory model) and a new §16 (Labeeb-first
  transparency principle).
- `apps/backend/CLAUDE.md` — chat service description, new
  endpoints, new action classes.
- `docs/context/open-questions.md` — embeddings + multi-device
  sync remain open follow-ups.

## Alternatives considered

- **In-memory only (status quo).** Rejected — every reload loses
  context; the product cannot feel personal.
- **One giant prompt prepended on every call.** Rejected —
  scales poorly and conflates retrieval policy with prompt
  construction; tested informally before this ADR, prompt
  growth wins by the third turn.
- **External vector DB up front.** Rejected for now — adding a
  vector store before we have user content to retrieve over is
  premature. The `retrieve()` seam is the only thing a future
  ADR needs to change.
- **Treat sensitive memory as private from Labeeb by default.**
  Explicitly rejected — see §1 above. Multi-tenant safety
  intuitions do not transfer to a single-user product.

## Open follow-ups

- Embedding-based retrieval (likely a separate ADR; the
  `retrieve()` method is the seam).
- Background scheduler for Drive sync (currently manual via
  `POST /api/memory/sync-drive`).
- Episodic → durable rollup policy (when does a recurring chat
  observation get promoted into `memory_records`?).
- A user-facing memory inspection UI in the Focus Panel.
- Cross-device sync of the SQLite store.
