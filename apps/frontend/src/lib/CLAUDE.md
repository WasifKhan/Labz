# frontend lib/ — Scoped Claude Operating Context

Inherits from [`../../CLAUDE.md`](../../CLAUDE.md) (frontend) and the
root [`../../../../CLAUDE.md`](../../../../CLAUDE.md). Read those first.

## Contract

The frontend's API + utility layer. Everything that is **not** a React
component or a CSS file lives here: the API client (`api.ts`), hooks
(`useFoo`), pure helpers (`format.ts`, `mime.ts`, `sanitize-html.ts`,
`keyboard.ts`), client-side identity (`auth.ts`, `sessionId.ts`),
greeting / appearance state, and the voice + jobs sub-layers.

`api.ts` is the **single fetch boundary** — every backend call (and
every error-envelope shape) flows through it. Components and hooks
consume it; no other file in the repo issues `fetch()` against the
backend. A new endpoint is added to `api.ts` first, then surfaced
through a hook, then rendered by a component.

## Allowed imports

- Other files in `src/lib/`.
- Typed contracts from `@waz/contracts`.
- React (for hooks).

## Forbidden imports

- `src/components/` — the dependency is one-way. A hook that needs
  to coordinate with a component does so by exposing state /
  callbacks; the hook does not import the component.
- Direct `fetch()` outside `api.ts`.
- Anything from `apps/backend/`. The contract package is the only
  cross-app surface.

### Known callouts (not new violations)

- `lib/jobs/applyToJob.ts` imports `useFocus` from
  `components/focus/context`. The focus context provider is
  architecturally plumbing (a React-context seam, not a visual
  component) — until / unless it moves into `lib/focus/`, this
  is the single legitimate `lib/ → components/` edge.
- `lib/voice/adapters/serverTts.ts` calls `fetch()` directly to
  consume the `/api/voice/speak` streaming response. `api.ts`
  models JSON request/response with the `Loadable<T>` envelope,
  which does not fit a streaming audio body. This is the single
  legitimate `fetch()` outside `api.ts`.

Adding a third exception is a code-review reject; either grow
`api.ts` to cover the new case or open the discussion about
moving the context surface out of `components/`.

## Conventions

- Hooks are `useFoo` and live at the top of `lib/` or under a
  scoped subfolder (`lib/jobs/useApplyToJob.ts`,
  `lib/voice/...`).
- Pure helpers are lowercase noun files (`format.ts`, `mime.ts`,
  `keyboard.ts`, `sanitize-html.ts`).
- `api.ts` exports one function per endpoint, named after the
  endpoint family (`fetchInbox`, `applyToJob`, `prepareGmailSend`).
- The `Loadable<T>` envelope from `api.ts` is the canonical shape
  for "data + loading + error" in hooks; do not redeclare a local
  variant.
- Tests live alongside the file under test
  (`greeting.test.ts`, `appearance.test.tsx`,
  `localPermissions.test.ts`).

## Common mistakes to avoid

- Caching an approval token or session secret in `localStorage`.
  Forbidden — see frontend `CLAUDE.md` Common Mistakes.
- Reaching `import.meta.env` or a hard-coded backend URL outside
  `api.ts`. The base URL is resolved in one place.
- Letting a hook silently swallow an error envelope. The
  `Loadable<T>` `error` field is the rendering contract; a hook
  that catches and discards is the bug.
