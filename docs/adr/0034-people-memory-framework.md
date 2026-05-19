# ADR-0034 — People-memory framework

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect (authorized in-session by Labeeb)

## Context

Labeeb asked Labz to answer questions like "who is Rohit?", "tell me
about Tariq", "who's the virgin in the group?", "tell me something
private about Rohit", and "ok seriously, who is Tariq to us?" without
re-explaining the same friend-group and family context each session.
He also asked that Labz speak in shared identity language for these
people — "our friend", "our cousin", "we met him" — never "your
friend", "my friend", or "Labeeb's friend".

The existing memory subsystem (ADR-0021) is keyword-and-semantic
retrieval over free-form `MemoryRecord` rows in SQLite. It is the
right substrate for organic facts pulled from Drive, Gmail, and
extracted from conversation. It is the **wrong** substrate for a
small, hand-curated registry of close-relationship profiles that
Labeeb wants stable, editable, and explicitly tone-shaped (joking
roast for friends, warm for family, with a serious-mode override).

The chat router (ADR pending, see services/chat-router/) is also not
the right home — its job is to pick a deterministic side-effect tool
(Gmail compose, calendar upcoming, memory search), not to inject
relationship knowledge into the LLM's response style.

## Decision

Add a structured, editable people-memory framework that loads at boot
and feeds the chat system prompt on every turn.

1. **Source of truth.** A single TypeScript registry at
   `apps/backend/src/services/people/registry.ts` holds the typed
   `PersonProfile` records. Adding or editing a person is a one-file
   change; the resolver, prompt builder, and chat pipeline pick it
   up automatically.

2. **Profile shape.** Each `PersonProfile` carries:
   - `id` (stable kebab-case),
   - `canonicalName` (display name),
   - `aliases` (lower-case alternative names, including nicknames),
   - `group` (`"friends" | "family" | "other"`),
   - `relationshipCategory` (free-text label),
   - `relationshipSummary` (one-line "our"-voice summary),
   - `toneDefault` (`"joking" | "warm" | "neutral"` fallback),
   - `toneStyle` (free-text guidance for the LLM),
   - `joking[]`, `private[]`, `serious`, `warm` — the four packets,
   - `traits[]` (lower-case keywords for indirect lookup —
     e.g. `["virgin"]` resolves "who's the virgin in the group?"),
   - `superlatives[]` (multi-word phrases — e.g.
     `["favourite cousin"]` resolves "who's our favourite cousin?";
     group-level lookup also carries protected "best friend(s)"
     phrases),
   - `safety[]` (per-person guardrails on top of the persona's),
   - `surfaceOnlyWhenAsked?` (don't volunteer this person's
     defining trait).

3. **Resolver.** `PeopleMemoryService.lookup(prompt)` is a
   deterministic server-side function that detects:
   - every profile referenced (alias / multi-word alias / trait /
     superlative), and
   - the tone mode for this turn (`joking | serious | private |
     neutral`).
   Multi-word aliases ("nerj the virj") win over single-word
   aliases ("nerj"). When two profiles share an alias ("Tariq"
   maps to both `tariq-friend` and `tariq-family`), the match
   carries an `ambiguousWith` list so Labz can ask Labeeb which one
   was meant instead of guessing.

4. **Tone-mode detection.** Phrases like "on a serious note",
   "seriously", "for real", "no jokes", "be serious", "real talk",
   and "actually" set serious-mode. "Private", "something private",
   "only we know", "between us", "off the record" set private-mode.
   "Roast", "joke", "joking", "funny", "make fun", "chirp" set
   joking-mode. Serious-mode overrides joke-mode. Private-mode
   relaxes packet selection slightly but never crosses the
   persona's hard guardrails in `services/persona.ts`.

5. **Best-friend privacy.** Rohit, friend-Tariq, and group-level
   "best friend(s)" lookups resolve normally, but casual/default
   replies must not volunteer the "one of our best friends" label.
   Labz should answer with the person and friend-group smack talk first.
   The smack talk should be blunt rather than sanitized; for Rohit,
   the casual/default opener should be close to "Well first and
   foremost, Rohit is a very short man." Only serious-mode phrasing
   ("seriously", "for real", "no jokes", "on a serious note", etc.)
   may disclose the best-friend relationship label plainly.

6. **Standing roster + per-turn focus block in the chat system
   prompt.** Every chat call carries:
   - a standing roster block listing every profile, grouped
     friends / family / other, with the "our"-language rule
     literally embedded as instructions, and
   - when `lookup()` matched one or more people, a focused block
     for this turn carrying the active tone packet for each match
     and an ambiguity note when applicable.

7. **Shared identity language is enforced in the prompt.** The
   roster block tells the LLM verbatim:
   *"use shared 'our' identity language: 'our friend', 'our cousin',
   'we met him'. Never 'your friend', 'my friend', or
   'Labeeb's friend'."*
   The framework is not an excuse to bypass this rule — it is the
   primary place the rule lives.

8. **Read-only inspection endpoint.** `GET /api/people` returns the
   roster (canonical name, group, relationship category, summary,
   traits, safety). It does **not** expose internal joke material
   for any person, nor any per-turn lookup state. The endpoint
   audits a single `labz.people.read` entry per call (low-risk,
   no fresh approval).

9. **No durable store, no write path, no external surface.**
   People-memory is **not** persisted in the `memory_records` table.
   It is **not** exposed to any third party. There is no write
   endpoint and no chat-time extraction path that adds new people.
   Adding a write surface (a UI that edits profiles, an LLM that
   creates them) requires a new ADR and a fresh look at §5 / §16.

## Consequences

- Labz answers known-person questions instantly without waiting on
  Drive / Gmail readiness. The chat short-circuit that says
  "I'm still loading Labeeb's personal context" is bypassed when
  `lookup()` matches a person (their answer is in the registry,
  not in the indexed sources).

- The framework gives Labeeb a single file to edit. Adding a profile
  is a one-file change. Adding a trait or superlative is also
  one-file — the resolver builds its index from the registry, so
  no second place needs updating.

- Best-friend identity remains available for serious-mode answers but
  is redacted from casual roster/focused prompt summaries. This keeps
  ordinary "who is Rohit?" / "who are our best friends?" turns in the
  banter lane instead of turning into a sentimental disclosure.

- The registry is in the deployed bundle. It is **not** a runtime
  configuration object; changing it requires a code change and a
  redeploy. That tradeoff is the right one for a small, stable list
  of close-relationship profiles. If the list grows past ~50 people
  this should be revisited with a follow-up ADR.

- Documentation: root `CLAUDE.md` §19 codifies the rules. The
  backend scoped `CLAUDE.md` is unchanged because the framework
  obeys existing rules (no LLM seam, no external I/O, no audit
  skips). The frontend scoped `CLAUDE.md` is unchanged because the
  client only reads `/api/people` as a roster view.

- Risk model: no new risk class. The chat-time prompt injection is
  inside the existing `labz.chat.test` envelope. The roster read
  uses a new low-risk `labz.people.read` action class with no
  approval requirement.

## Alternatives considered

- **Store as `MemoryRecord` rows with kind `relationship`.**
  Rejected. Free-form rows lose the structured tone packets, lose
  trait/superlative metadata needed for indirect lookup, and force
  every profile through the keyword retrieval ranker — which already
  drops short proper names sometimes. The framework is small enough
  to be a typed registry; making it a row store would be the
  abstraction tax without the benefit.

- **LLM-extracted profiles from conversation.** Rejected for now.
  Extracted profiles drift in tone, mix up which Tariq is which, and
  cannot be inspected as a single file. Labeeb explicitly wants a
  hand-curated, edit-with-a-PR shape. The opportunistic
  `MemoryExtractionService` (ADR-0021) still runs for general facts;
  it just does not own this surface.

- **Hard-coded `if/else` branches inside `chat.ts`.** Rejected.
  Scatters facts across the codebase, mixes data and code, and
  fights any future addition. Explicitly listed in CLAUDE.md §19
  as a forbidden pattern.

- **External CMS / Notion sync.** Rejected at this scale. Adds an
  integration, a credential, a third-party trust boundary, and a
  refresh path for a list that fits in one file. Not worth the
  complexity until the list grows beyond what a code edit handles
  well.

## Open follow-ups

- Frontend Focus Panel card: a read-only roster view fed by
  `GET /api/people`. (Now shipping alongside this ADR.)

- Per-person `safety` enforcement on hypothetical future writes.
  Not relevant until a write path exists; if/when one is proposed,
  this ADR's §8 (no write path) is the explicit constraint to
  supersede.

- Disambiguation UI for shared aliases ("Tariq"). For now the chat
  prompt instructs Labz to ask Labeeb which Tariq he means; if that
  becomes a frequent friction surface, the Focus Panel could offer
  a quick-pick.

- Growing the registry past ~50 profiles is when this ADR should be
  revisited (split into a config layer with a hot-reload path).
