# ADR-0023 — Semantic memory retrieval (embeddings)

- **Status:** Accepted
- **Date:** 2026-05-15
- **Owner:** product-architect
- **Supersedes / extends:** [ADR-0021](./0021-persistent-memory-and-labeeb-transparency.md) §"Open follow-ups"

## Context

[ADR-0021](./0021-persistent-memory-and-labeeb-transparency.md) lands
the persistent memory subsystem with deliberately simple retrieval:
case-insensitive substring scoring + recency + salience. That works
when the user's query and the stored record share literal words, and
falls apart the moment Labeeb paraphrases ("how's the job hunt going?"
should match `"jobs.target.role"` even though no word overlaps).

The ADR-0021 acceptance condition explicitly named embeddings as an
open follow-up and `MemoryStoreService.retrieve()` as the swap seam.

The dimensions we need to fix:

1. **Recall.** Lexical retrieval misses paraphrases, synonyms, and
   restated themes — the bulk of what continuity-aware memory needs.
2. **Drive truth/diary content.** Long-form LLM-summarised memory
   records are exactly the case where literal-word matching fails;
   embedding similarity is the standard fix.
3. **Add OpenAI consumer cleanly.** `apps/backend/CLAUDE.md` §2
   limits the OpenAI surfaces to chat (LlmProvider) and TTS
   (OpenAiSpeechProvider). A fourth consumer needs an ADR; this is
   that ADR.

## Decision

Labz adds a server-side embedding-based semantic retrieval layer on
top of the existing `MemoryStoreService.retrieve()` seam.

### 1. Embedding provider

New module `apps/backend/src/providers/openai-embeddings.ts`,
modelled on `openai-speech.ts`:

- Exports an `EmbeddingProvider` interface — `embed(texts: string[]):
  Promise<number[][]>` plus the standard `id` / `isConfigured()` pair.
- `OpenAiEmbeddingProvider` is the only authorised implementation
  for now. Default model `text-embedding-3-small` (1536-d). The
  swap seam is the interface, not the SDK.
- Authorised consumers (catalogued in `apps/backend/CLAUDE.md` §2):
  exclusively `MemoryStoreService` and the off-path `EmbeddingBackfillService`.
  No route is allowed to embed arbitrary user input directly — every
  embedding call goes through `MemoryStoreService.ensureEmbedding()`.

### 2. Storage

New table `memory_embeddings`:

```
CREATE TABLE memory_embeddings (
  record_id TEXT PRIMARY KEY REFERENCES memory_records(id) ON DELETE CASCADE,
  model     TEXT NOT NULL,
  dim       INTEGER NOT NULL,
  vector    TEXT NOT NULL,        -- JSON-encoded float[]
  created_at TEXT NOT NULL
);
```

Schema version bumps to 9. The additive-migration path in
`db/index.ts` handles the upgrade.

Vectors are stored as JSON to keep the storage portable; we are
not adopting a SQLite vector extension. With < a few thousand
records, brute-force cosine scan is < 5 ms — well below the chat
request budget. Future ADR can swap in `sqlite-vec` / pgvector /
external vector DB; the seam is `MemoryStoreService.retrieve()`.

### 3. Retrieval policy

`MemoryStoreService.retrieve(query)` now produces a blended score:

```
score = lexicalHits * 25
      + salience
      + recencyBoost (0..30 over the last 60 days)
      + cosineSimilarity * 50  // NEW
```

Only records with a stored embedding contribute the cosine term;
records without an embedding fall back to the pre-ADR-0023 score.
A query whose text fails to embed (LLM offline, rate-limited, etc.)
degrades gracefully — the lexical path still runs.

`includeRecent` semantics, audit logging, and the existing return
shape are unchanged.

### 4. Best-effort write-side embedding

On `MemoryStoreService.upsert`, after the record row is written:

- The service synchronously enqueues a background `ensureEmbedding(id)`
  task by calling `EmbeddingBackfillService.embedRecord(id, content)`.
- The HTTP call returns the record immediately — embedding runs in
  a fire-and-forget promise. A failure to embed is audit-logged
  (with metadata only) and never propagated.
- On Drive-sync upserts and rollup upserts, embeddings flow through
  the same path; there is no second mechanism.

A new `POST /api/memory/embed-backfill` route runs a one-shot
backfill across every record that lacks an embedding. Useful after
an embedding-model change. Off-path (no scheduler hook); operator-
triggered only.

### 5. Permissions

Three new action classes, all low-risk + no fresh approval:

| Class                          | Purpose                                                    |
|--------------------------------|------------------------------------------------------------|
| `labz.memory.embed.write`       | Persist or overwrite a record's embedding row.             |
| `labz.memory.embed.read`        | Read embeddings (used internally by retrieve).             |
| `labz.memory.embed.backfill`    | One-shot backfill across the corpus.                       |

Audit entries record record-id, model, dim, byte count — never the
vector or the source content. No new sensitive data class is
introduced; embeddings derive from data already governed by the
`memory_records` row.

### 6. Configuration

| Env var                                  | Default                       | Purpose                                              |
|------------------------------------------|-------------------------------|------------------------------------------------------|
| `LABZ_MEMORY_EMBEDDINGS`                  | `"true"`                      | Master toggle. `"false"` keeps lexical-only retrieval. |
| `OPENAI_EMBEDDING_MODEL`                 | `text-embedding-3-small`      | OpenAI model id.                                       |
| `OPENAI_EMBEDDING_DIM`                   | `1536`                        | Sanity-check; mismatched dims refuse to store.        |
| `OPENAI_EMBEDDING_TIMEOUT_MS`            | `15000`                       | Per-batch timeout.                                     |
| `LABZ_MEMORY_EMBED_BATCH_SIZE`            | `16`                          | Max texts per OpenAI call.                             |
| `LABZ_MEMORY_RETRIEVE_COSINE_WEIGHT`      | `50`                          | Embedding-similarity weight in the blended score.     |

## Consequences

**Durable wins:**

- Retrieval now matches paraphrased queries — the foundation of a
  continuity-aware assistant.
- Drive-summarised long-form memory becomes first-class retrievable
  context; previously it was effectively invisible to lexical search.
- The seam stays narrow — every embedding call routes through one
  service, every storage row references back to a `memory_records`
  row, ON DELETE CASCADE keeps the table coherent on revocation.

**Downsides:**

- A second OpenAI surface is now authorised. The risk profile is
  the same as the existing chat/TTS surfaces (no external state
  change; metadata-only audit logging), but the §2 catalogue grows.
- Embeddings have a recurring cost (per-record on first write, plus
  the chat-time query embed). Default model is the cheapest in the
  catalogue; batch size + caching reduce the count further.
- Cross-model migration requires a full backfill. The
  `POST /api/memory/embed-backfill` route exists for this; until
  the operator runs it, mixed-model rows still score against the
  current query (lexical fallback handles them).
- SQLite brute-force scan is fine at our scale but is not a
  long-term answer. The retrieval seam is unchanged — the next
  ADR can swap to a vector DB without touching callers.

**Docs updated alongside this ADR:**

- `apps/backend/CLAUDE.md` §2 — adds the embeddings consumer to
  the authorised list.
- `docs/memory/memory-architecture.md` — retrieval policy section.
- `.env.example` — new env vars.

## Alternatives considered

- **Keep lexical retrieval until a vector DB is chosen.** Rejected —
  the product gap is felt every chat turn that paraphrases.
- **Self-hosted embedding model.** Rejected for the foundation
  slice; the OpenAI surface is already authorised and the cost is
  small.
- **Adopt `sqlite-vec` immediately.** Rejected — extension adds an
  install-side dependency and the JSON-blob scan is fast enough
  for the corpus size we project this year. Trivial to lift later;
  the seam is the service method, not the storage shape.
- **Apply embeddings only at retrieval time (no per-record store).**
  Rejected — embeds every record on every chat call, which is both
  slower and more expensive than persisting once.

## Open follow-ups

- Vector storage tier (pgvector / sqlite-vec / external DB) when
  the corpus grows past ~10k rows.
- Embedding-model migration playbook (currently: run the backfill
  route after the env var change).
- Re-embedding on content edit (currently: any `upsert` of a record
  re-embeds, but a chained "edit then immediately retrieve" may
  beat the backfill — acceptable for now; the lexical fallback
  handles it).
