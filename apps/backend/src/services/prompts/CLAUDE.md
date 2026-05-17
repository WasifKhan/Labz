# services/prompts/ — Scoped Claude Operating Context

Inherits from [`../CLAUDE.md`](../CLAUDE.md) (services) and the
backend [`../../../CLAUDE.md`](../../../CLAUDE.md). Read those first.

## Contract

Files here build LLM system-prompt strings — and nothing else. One
file per consumer; the file is named for the consumer, not for the
prompt's content:

- `chat.ts` — `/api/chat` foundation-test prompt (ADR-0003, ADR-0007).
- `gmail-draft.ts` — `/api/google/gmail/draft-suggest` prompt
  (ADR-0011, extended by ADR-0015).

## Hard rules

1. **Pure construction.** No `fetch`, no provider calls, no DB reads,
   no audit appends, no side effects. A prompt builder takes typed
   context in and returns a string out.
2. **No I/O imports.** Do not import from `../../providers/`,
   `../../db/`, or `../../routes/`. Importing other services is
   allowed only for compile-time constants (`persona.ts`,
   `identity.ts` doctrine block).
3. **One consumer per file.** Splitting prompts shared across
   consumers is preferred over multiplexing inside a single file.
4. **Versioned prompt ids.** Each builder exports a stable
   `*_SYSTEM_PROMPT_ID` constant; bump the version when the prompt
   body changes meaningfully (audit pinning depends on it).
5. **Reviewable bodies.** The prompt text lives here, in plain TS —
   never loaded from a remote source or constructed from untrusted
   input.

## Tests

Live under `apps/backend/test/`:

- `chat-prompt.test.ts` — covers `prompts/chat.ts`.
- `adr-0011-draft-suggest.test.ts` — covers `prompts/gmail-draft.ts`.
- `adr-0015-orchestration-preferences.test.ts` — covers preference
  injection across both.
