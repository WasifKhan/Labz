# ADR-0007 — Labeeb-first identity model and pronoun resolution

- **Status:** Accepted
- **Date:** 2026-05-13
- **Owner:** Labeeb

## Context

Root [`CLAUDE.md`](../../CLAUDE.md) §1 already states that Labz is a
private personal AI for a single user (Labeeb). The agent specs in
[`../agents/`](../agents/) and the product vision in
[`../product/product-vision.md`](../product/product-vision.md) treat
multi-user as out of scope.

In practice the foundation slice has been drifting toward generic
"assistant talking to an unknown user" behavior: the chat system
prompt does not identify Labeeb, the home page reads as a SaaS
dashboard, and Labz answers personal questions ("when am I born?")
with "I don't have access to personal information" even when the
configured Google account would give it that access.

This ADR fixes the identity model and pronoun resolution so future
code and prompts stop treating the speaker as an anonymous user.

ADR-0031 strengthens this rule: Labz is AI Labeeb, and "Labz" is the
casual name for AI Labeeb. This ADR remains the canonical base for
single-user pronoun resolution and missing-integration semantics;
ADR-0031 is the canonical product identity layer on top.

[ADR-0001](./0001-decisions-deferred.md) item #5 deferred "identity
model beyond single-user (Labeeb)." This ADR does **not** un-defer
multi-device or multi-user — both remain open. It only formalizes
what *single-user, Labeeb-first* means for prompts, agents, memory,
and the UI.

## Decision

1. **Single user is canonical.** Labz has exactly one principal:
   Labeeb. There is no anonymous-user mode, no demo mode, and no
   tenant model. Any code that branches on "which user" is a bug.

2. **Pronouns spoken by the user resolve to Labeeb.** When the user
   types "I", "me", "my", "myself", "mine", "we", "us", or
   "our", agents and prompts interpret these through the AI-Labeeb
   frame: the human speaker is real Labeeb and Labz is AI Labeeb.
   Examples:

   | User says                        | Resolves to                                  |
   |----------------------------------|----------------------------------------------|
   | "when am I born?"                | "what is Labeeb's date of birth?"             |
   | "email myself a copy"            | "send to Labeeb's configured primary email"   |
   | "what's on my calendar?"         | "what's on Labeeb's connected calendar?"      |
   | "look through my drive"          | "search Labeeb's connected Google Drive"      |
   | "what did I do yesterday?"       | "review Labeeb's recent activity"             |
   | "where did we go to high school?"| "search Labeeb's education/life memory"       |

3. **Identity facts come from a single source.** The personal
   identity record (display name, primary email, etc.) is loaded
   from the local environment configuration at boot. The
   `applicant` block in [`../../apps/backend/src/config.ts`](../../apps/backend/src/config.ts)
   is the canonical seed for that record in the foundation slice;
   it is non-secret and safe to surface server-side. Future memory
   layers may augment it with attributed facts, but they must not
   override the configured primary email or display name without a
   later ADR.

4. **Missing required integration ≠ missing fact.** When a personal
   question needs data from an integration (Gmail, Drive, Calendar,
   Google profile), the agent **must distinguish**:

   - **Integration not configured** — surface as an app-level
     configuration error, not as a conversational "I don't know."
     The UI shows a clear missing-config message; the chat reply
     names the missing piece (e.g., "Google not configured —
     `GOOGLE_CLIENT_ID` missing in `.env`").
   - **Integration configured but not connected / scope missing** —
     same posture: surface the broken integration explicitly and
     name the remedy (run consent, re-grant scope).
   - **Integration reachable but data genuinely absent** — only
     then is "unable to verify" a valid answer, and it must say
     *what was checked*.

5. **No fabrication.** Pronoun resolution does not authorize
   guessing facts. An agent that cannot reach a configured source
   for a Labeeb-fact says so; it does not invent the fact and it
   does not say "I don't have access to personal information"
   when the source is configured.

6. **Secrets posture unchanged.** Even though this is a personal
   app, secrets stay out of the repository: `.env` (git-ignored)
   and a 0600 token file remain the foundation mechanism per
   [ADR-0004](./0004-google-oauth-foundation.md) §4. Tokens are
   never exposed to the frontend. Logs continue to redact
   credentials.

## Implementation seams

- **Personal-context resolver** — a server-side component that
  takes a personal-fact request ("date of birth", "primary email",
  "next calendar event", "recent inbox subjects") and either
  returns a source-attributed answer or returns a structured
  *cannot-resolve* reason (`not-configured`, `not-connected`,
  `scope-missing`, `not-found`). The chat path consults this
  before falling back to the LLM.
- **Chat system prompt** is built per-request to embed:
  - Labeeb's display name and primary email (from configuration).
  - Labz's AI-Labeeb identity doctrine and direct identity examples.
  - The current Google connection state and enabled surfaces.
  - Pronoun-resolution and shared-context rules above.
  The prompt continues to forbid taking external action without an
  approval gate (root CLAUDE.md §5.2 / §12).
- **`/api/status`** gains a `personal` layer that reports
  identity-loaded + per-integration health so the frontend can
  render a clear "required integration missing" state on load.

## Frontend posture

- The home page treats Labz as the centerpiece — a personal command
  surface, not a SaaS dashboard.
- Required-integration failures are rendered as an explicit error
  state at the top of the home page, not as silent panel-level
  degradation.
- The dev "Labz visual state" affordance is hidden unless
  `?dev=1` is set in the URL.

## Out of scope

- Multi-user, multi-tenant, account switching.
- Multi-device session synchronization (ADR-0001 item #5).
- Memory writes from the personal-context resolver — that remains
  the Personal Context and Memory agent's purview.
- Voice / biometric identity beyond the existing single-user posture.

## Consequences

- The chat system prompt is no longer static; it is composed from
  configuration at request time. The `chat.system-prompt.ts` module
  exposes a builder, not a constant.
- The `/api/status` contract gains a `personal` `LayerStatus`.
  Frontend consumers must handle the new field.
- "I don't know your birthday" is now a bug whenever Google or
  another configured source could in principle provide it. The QA
  test for chat covers that case.
- Future ADRs that authorize new personal data sources (e.g., a
  health surface) must also extend the personal-context resolver
  and the `/api/status` `personal` layer.

## Alternatives considered

- **String-replace pronouns in the prompt.** Rejected: fragile,
  invisible at debug time, and does not address the
  missing-data-vs-missing-permission failure mode.
- **Embed identity directly in the model fine-tune.** Out of
  scope; the LLM-routing ADR is not written yet, and tying
  identity to a specific provider would be premature lock-in.
- **Hard-code Labeeb's personal facts into the repo.** Rejected:
  forbidden by §12 / secrets posture. The `.env` seed is non-
  secret identity *configuration*, not personal data of record.

## Related

- Root [`CLAUDE.md`](../../CLAUDE.md) §1, §5, §12.
- [`../agents/identity-permissioning-security.md`](../agents/identity-permissioning-security.md).
- [`../agents/personal-context-memory.md`](../agents/personal-context-memory.md).
- [`../product/product-vision.md`](../product/product-vision.md).
- [ADR-0003](./0003-openai-foundation-test.md) — chat path.
- [ADR-0004](./0004-google-oauth-foundation.md) — Google read seam.
