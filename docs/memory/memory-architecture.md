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

## Anti-patterns (forbidden)

- Treating Episodic memory as an "everything we saw, forever"
  archive.
- Promoting Episodic into Durable automatically based on LLM
  judgment without an explicit policy.
- Hydrating LLM prompts with Sensitive memory by default.
- Caching Sensitive memory anywhere outside its layer's storage.

## Open questions

- Persistence layer per memory layer. ADR(s) required.
- Embedding / semantic-recall posture per layer.
- How long-term summarization (Episodic → Durable rollup) is
  triggered and policed.
- Cross-device synchronization model.
