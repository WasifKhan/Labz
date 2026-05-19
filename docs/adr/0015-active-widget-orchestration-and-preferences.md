# ADR-0015 — Active-widget command orchestration and durable user preferences

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Labeeb
- **Extends:** [ADR-0007](./0007-labeeb-first-identity.md) (Labeeb-first identity & personal-fact resolution), [ADR-0011](./0011-llm-gmail-draft-suggest.md) (LLM-backed Gmail draft suggestions)
- **Related specs:** [`docs/agents/orchestration.md`](../agents/orchestration.md), [`docs/agents/personal-context-memory.md`](../agents/personal-context-memory.md), [`docs/memory/memory-architecture.md`](../memory/memory-architecture.md), [`docs/product/home-layout.md`](../product/home-layout.md)

## Context

Today Labz has a competent **command bus** in the frontend
(`apps/frontend/src/components/command/`): the LabzHeader parses typed
or voice input through `parseCommand()`, resolves it to one of
`{action, open, clear, chat, noop}`, and dispatches it. Renderers in
the Focus Panel register handlers (`draft / send / apply / cancel`)
via `useCommand().registerHandlers(...)`, and rail modules register
searchable entries via `registerEntries(kind, [...])`. Anything the
parser doesn't recognise falls through to `/api/chat` as a question.

That model gets us "open the second one", "send the draft", and "apply
to this", but it has a clear gap: **the active widget's state is not
addressable.** When a Gmail draft is being edited in the Focus Panel
and Labeeb types "make this more concise" or "say I'm only interested
above 250K CAD", the parser sees no known verb, falls through to
`/api/chat`, and the draft does not update. The active widget can be
*acted on* with explicit verbs, but it cannot be *modified in place*
through natural-language instruction. ([`docs/product/home-layout.md`](../product/home-layout.md) §3
already names this seam; this ADR fills it.)

Two further gaps make that worse:

1. **No durable preference store.** Labeeb can say "I only want roles
   above 250K CAD" today, but there is nowhere to put that fact, so
   the next draft does not know it. The personal-context-memory
   agent's durable layer ([`docs/memory/memory-architecture.md`](../memory/memory-architecture.md))
   has no backing store on the backend yet.
2. **No structured "active context" channel** between the renderer
   and the command bus. Renderers expose *handlers* (`draft / send / ...`)
   but not the *state* the orchestrator would need to reason about
   ("there is a draft body of N chars to a known recipient, in this
   thread"). Without that, a generic "modify the visible thing"
   intent has nothing to bind to.

The product change Labeeb asked for in this iteration is:

> Chat and voice commands must intelligently interact with, modify,
> and control the main display widget. Example: a draft is visible;
> "change this drafted response to say I am only seeking job
> opportunities above 250K CAD" must update the visible draft, and
> ideally save that preference so future drafts apply it
> automatically.

The naive shortcut — "just call the LLM in the browser and have it
edit the text on-screen" — violates `apps/frontend/CLAUDE.md` §2 (no
third-party calls from the browser) and `apps/backend/CLAUDE.md` §2
(LLM consumers are explicitly listed; adding a third requires a new
ADR). The right move is to *extend the existing authorised consumer*,
not introduce a new one, and to *expose enough structured state from
the renderer* to make routing deterministic on the frontend.

## Decision

This ADR makes three named, bounded changes. None of them adds a new
LLM consumer.

### 1. Frontend command orchestrator (heuristic, no LLM)

The existing `command/parser.ts` becomes **active-context-aware**.

A new piece of `CommandContext` state — the **active context** — lets
the currently-mounted Focus Panel renderer publish a structured
snapshot of *what the user is looking at* in addition to the existing
*what verbs apply to it*:

```ts
// Frontend, apps/frontend/src/components/command/context.tsx
export type ActiveContextDescriptor =
  | {
      kind: "gmail-message-draft";
      messageId: string;
      hasDraft: boolean;          // is a draft currently editing?
      draftBody: string;          // current draft text (may be empty)
      recipientAddress: string;
      subject: string;
      threadId: string | null;
      /** Apply a natural-language modification to the visible draft. */
      onModify(hint: string): Promise<void>;
    }
  | { kind: "gmail-message-view"; messageId: string }
  | { kind: "job"; canonicalId: string; supports: ReadonlyArray<"apply"> }
  | { kind: "generic"; label: string };

registerActiveContext(getter: () => ActiveContextDescriptor | null): () => void;
getActiveContext(): ActiveContextDescriptor | null;
```

`parseCommand(text, focus, active)` now classifies into these intents
(the first three are existing; the rest are new):

| Intent             | When it fires                                                                 |
|--------------------|-------------------------------------------------------------------------------|
| `action`           | Explicit verb match (`send / apply / cancel / draft`) **and** a handler is registered. |
| `open`             | Explicit `open / show / find / view` + matchable kind keyword.                |
| `clear`            | Explicit `back / clear / dismiss`.                                            |
| `modify_active`    | Active context is **modifiable** (has `onModify`) and the input is not a known verb / open phrase. |
| `save_preference`  | Phrase patterns ("save / remember / from now on … I [only] / never / always …") with a structured value. Co-fires with `modify_active` when relevant. |
| `chat`             | Fallback — typed input sent to `/api/chat`.                                   |
| `noop`             | Empty input.                                                                  |

`modify_active` is the central new affordance. It hands the user's raw
text to the active renderer's `onModify(hint)` callback. The renderer
is responsible for translating that hint into the right backend call
(for a Gmail draft, the extended `/api/google/gmail/draft-suggest`).

`save_preference` is a **soft** intent: the parser only emits it when
it can extract a structured `{ key, value }` pair from a known phrase
template, and the dispatch path is "save the preference + brief voice
ack." It does **not** parse arbitrary statements into preferences —
that is a classic over-collection failure mode (root [`CLAUDE.md`](../../CLAUDE.md) §4
"data minimization", `docs/memory/memory-architecture.md` §99 "no
unbounded dump"). The parser owns a short, named list of patterns;
extending it is a single-file change.

The parser stays deterministic and testable. **No LLM is added** to
the orchestration layer. The LLM only enters the picture inside the
already-authorised `gmail-draft.suggest` path when the user asks for a
draft modification.

### 2. Extend `/api/google/gmail/draft-suggest` with modify-mode

ADR-0011 already authorises `/api/google/gmail/draft-suggest` as one
of exactly two `LlmProvider` consumers on the backend. We **extend the
same path** — same action class `google.gmail.draft.suggest`, same
risk class (low), same body-redaction discipline, same rate limit —
to accept an additional optional field on the request:

```ts
export interface GmailDraftSuggestRequest {
  messageId: string;
  userHint?: string;
  currentDraft?: string; // NEW. Plain-text of the existing draft.
}
```

When `currentDraft` is present, the system prompt builder switches to
**modify-mode**: instead of "draft a reply from scratch", it tells the
model "the user has an existing draft and wants it modified per the
hint; rewrite the draft while preserving meaning, recipient, subject."
The same conservative rules apply (no invented facts, no Markdown,
plain text only, leave bracketed placeholders for unknowns).

**Trust class of `currentDraft`.** This is user-authored content,
same trust class as the existing `userHint` field. It is **not** a
read of upstream inbox content. ADR-0011 §2's rule that the browser
must not send the original Gmail message body is unchanged — the
backend still loads that body server-side via the gmail.modify scope
when modify-mode runs. The browser sends only what Labeeb and Labz
have already collaboratively produced.

**Audit log.** A new metric — `currentDraftLength` (character count
only) — joins the existing `originalBodyLength`, `draftBodyLength`,
`userHintLength` in the audit entry. Bodies remain absent from the
log, in line with ADR-0009 §5.

**No new action class. No new LLM consumer.** The backend
`CLAUDE.md` §2 still names ADR-0003 + ADR-0011 as the only two
authorised paths; ADR-0015 does not add a third.

### 3. Durable user preferences

Add a small, generic preference store served from the backend SQLite
(consistent with `docs/memory/memory-architecture.md` §11 durable
layer; this is the foundation slice of the durable layer's
implementation).

**Storage** — `user_preferences` table:

| Column      | Type    | Notes                                                  |
|-------------|---------|--------------------------------------------------------|
| `key`       | TEXT    | Stable preference key (e.g. `jobs.compensation.floor`). |
| `value_json`| TEXT    | JSON-encoded value. Free-form per key.                  |
| `source`    | TEXT    | How it was set: `user`, `inferred`, `system`.            |
| `note`      | TEXT    | Human label — what this preference means.               |
| `updated_at`| TEXT    | ISO timestamp.                                           |

`PRIMARY KEY (key)` — last write wins; revoke is `DELETE`.

**Action classes** (`apps/backend/src/services/permissions.ts`):

| Action class           | Risk | Reversibility  | Fresh approval |
|------------------------|------|----------------|----------------|
| `preferences.read`     | Low  | Reversible     | No             |
| `preferences.write`    | Low  | Reversible     | No             |
| `preferences.delete`   | Low  | Reversible     | No             |

Justification for `low` on write/delete: single-user, local-only
state that never reaches an external system. The act of issuing the
write *is* Labeeb's authorisation. Consistent with how the catalog
already classifies `jobs.application.dismiss` and
`jobs.application.restore`. Audit-logged on every call.

**Endpoints**:

| Method   | Path                                  | Action class            |
|----------|---------------------------------------|-------------------------|
| `GET`    | `/api/preferences`                    | `preferences.read`      |
| `PUT`    | `/api/preferences/:key`               | `preferences.write`     |
| `DELETE` | `/api/preferences/:key`               | `preferences.delete`    |

**Reserved keys (initial set).** New keys do **not** require an ADR;
this list documents the seed shape so callers don't drift.

| Key                          | Value shape                                    |
|------------------------------|------------------------------------------------|
| `jobs.compensation.floor`    | `{ amount: number, currency: "CAD"\|"USD"\|... , basis: "annual"\|"hourly" }` |
| `jobs.locations.preferred`   | `string[]` (e.g. `["Remote (NA)", "Toronto"]`) |
| `email.tone.default`         | `"warm"` \| `"neutral"` \| `"crisp"`            |
| `email.signoff`              | `string`                                        |

**Hydration into prompts.** `PersonalContextService` reads preferences
and exposes them on `identity()` / `describe()`. The Gmail draft
system prompt (ADR-0011) embeds a "Labeeb's standing preferences"
section so every generated and modified draft is preference-aware
without any new LLM call.

**What this is not.** This is *not* the runtime Personal Context and
Memory agent ([`docs/agents/personal-context-memory.md`](../agents/personal-context-memory.md))
in its final form. It is the **durable-layer foundation** — a
flat-key persistent store that the future agent will own. It
deliberately does not implement: source attribution beyond a single
string, retention policies, embedding-based recall, sensitive-layer
isolation, cross-source entity resolution. Those each get their own
ADR when implemented.

## Consequences

What this unblocks:

- "Change this drafted response to …" updates the visible draft
  immediately (Gmail focus + draft editing).
- Future drafts and chat replies inherit standing preferences
  ("min comp ≥ 250K CAD") without any new LLM consumer.
- New widgets register an active-context provider with `onModify` and
  inherit the same orchestration — no changes to LabzHeader needed.
- `JobRenderer`, `BankAccountRenderer`, and future renderers gain a
  generic seam for "modify this in place" without each one growing
  bespoke chat plumbing.

What this does **not** unblock:

- Auto-send. Sends still take the ADR-0006 prepare → fresh-approval
  → send pipeline. The new "modify the draft" path stops at writing
  the new body into the editor — the user explicitly clicks Send.
- A new LLM consumer. Backend `CLAUDE.md` §2 still says ADR-0003 +
  ADR-0011 are the only two authorised paths.
- LLM-driven free-form preference extraction. The parser's
  preference detection is a short, named list of phrase patterns,
  not "feed every user utterance to a model and trust the JSON".
- Side-effecting actions from preferences. A preference being set
  never triggers a send, an apply, a delete. It only changes how
  future *suggestions* read.

Docs that change with this ADR:

- `docs/product/home-layout.md` §3 — adds the active-context
  provider contract alongside the existing handler / entries
  registries.
- `docs/memory/memory-architecture.md` — adds the foundation
  preferences-store table to the durable layer.
- `docs/risk-model/action-risk-classification.md` — adds the
  `preferences.*` rows.
- `apps/backend/CLAUDE.md` §2 — adds a note that ADR-0015 extends
  ADR-0011's existing consumer in modify-mode and adds the
  preferences surface; no third LLM consumer.

## Alternatives considered

- **LLM-backed intent classifier on the backend.** Would let the
  router handle free-form text without per-pattern code. Rejected:
  introduces a *third* `LlmProvider` consumer in violation of
  `apps/backend/CLAUDE.md` §2, and replaces deterministic, testable
  routing with model judgment. The single-user posture makes
  heuristic routing plenty good; we revisit if the parser starts
  failing in practice.
- **Inline LLM call from the browser.** Forbidden by
  `apps/frontend/CLAUDE.md` §2 + §3. Hard no.
- **Add a separate `/api/draft/modify` endpoint.** Same LLM
  consumer count, but a new action class duplicating
  `google.gmail.draft.suggest`. Rejected — the modify-mode is the
  same scope, same risk, same redaction posture as the suggest
  mode. The unified endpoint keeps the audit trail and rate-limit
  semantics aligned.
- **Auto-detect preferences from every utterance with an LLM.**
  Easy to demo, hard to bound; risk of silently writing wrong
  facts. Rejected: preferences are durable memory and durable
  memory is a deliberate write, not a side effect.
- **Skip the preferences store; just inline 250K-floor into a
  config var.** Wouldn't generalise to other preferences, wouldn't
  support inspection / revocation, and forces every future
  preference into env-file plumbing.

## Open follow-ups

- **`docs/agents/personal-context-memory.md`** still has the durable
  vs. episodic vs. sensitive distinction at the spec level only.
  This ADR is the durable-layer foundation; episodic, operational,
  and sensitive layers each need their own ADR.
- **Preference inspection UI** — for now `GET /api/preferences`
  returns the set as JSON. A Focus Panel inspector surface (kind:
  `profile`?) showing each preference, its source, and a revoke
  button is a small, future-friendly add.
- **LLM-assisted preference suggestion**, behind an explicit
  per-action approval: "I noticed you've said 'remote only' three
  times — save as preference? [grant / deny]". This is exactly the
  pattern the human-in-the-loop spec already describes
  ([`docs/workflows/human-in-the-loop.md`](../workflows/human-in-the-loop.md)) and
  would slot in without expanding ADR-0015's scope.
- **Multi-language parser.** The English parser is the source-of-
  truth grammar. Adding Spanish / Urdu / etc. is feasible; not
  scoped here.
