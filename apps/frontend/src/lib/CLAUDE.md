# frontend lib/ — Scoped Claude Operating Context

Inherits from [`../../CLAUDE.md`](../../CLAUDE.md) (frontend) and the
root [`../../../../CLAUDE.md`](../../../../CLAUDE.md). Read those first.

## Contract

The frontend's API + utility layer. Everything that is **not** a React
component or a CSS file lives here, partitioned into five
subdirectories — `lib/` itself carries no loose files anymore (only
the scoped subdirectories + this `CLAUDE.md`):

- **`api/`** — the **single fetch boundary**. Per-domain modules
  (`google.ts`, `jobs.ts`, `banking.ts`, …) share a single internal
  `_client.ts` (`request<T>`, `ApiError`, `Loadable<T>`,
  `onUnauthorized`, `buildUrl`, `errorMessage`) and are composed
  into the public `api` object by `api/index.ts`. Per
  [ADR-0036](../../../../docs/adr/0036-frontend-api-helper-split.md),
  callers import `api` from `@/lib/api` and never call `fetch()`
  outside this directory.
- **`util/`** — pure helpers with no React and no fetch. Lowercase
  noun files: `format.ts`, `mime.ts`, `keyboard.ts`,
  `sanitize-html.ts`, `sessionId.ts`, `liveSession.ts`,
  `greeting.ts`, `claudeOutput.ts`, `localPermissions.ts`.
  Re-exported through `util/index.ts`; callers import from
  `@/lib/util`.
- **`hooks/`** — cross-surface React hooks (`useFoo.ts`):
  `useAuth.ts`, `useStartupContext.ts`, `useWakeupGreeting.ts`,
  `useApplyToJob.ts`. Re-exported through `hooks/index.ts`;
  callers import from `@/lib/hooks`.
- **`appearance/`** — the appearance / theme provider and its
  test. Public entry is `lib/appearance` (resolves to
  `appearance/index.tsx`).
- **`voice/`** — the voice subsystem (adapters, agent, profile,
  startup, status, prepare, passive, check, pronunciation).
  Self-contained module tree; callers import `speak`, etc. from
  `@/lib/voice`.

A new endpoint is added to the matching per-domain module under
`api/` first, then surfaced through a hook in `hooks/`, then
rendered by a component. Adding a second `fetch()` site inside
`api/` outside `_client.ts` is a code-review reject.

## Allowed imports

- Other files in `src/lib/`.
- Typed contracts from `@waz/contracts` (imported directly — there is
  no `lib/contracts/` re-export wall; ADR-0036 §2 rejects it).
- React (for hooks).

## Forbidden imports

- `src/components/` — the dependency is one-way. A hook that needs
  to coordinate with a component does so by exposing state /
  callbacks; the hook does not import the component.
- Direct `fetch()` outside `src/lib/api/`.
- Anything from `apps/backend/`. The contract package is the only
  cross-app surface.

### Known callouts (not new violations)

- `lib/hooks/useApplyToJob.ts` imports `useFocus` from
  `components/focus/context`. The focus context provider is
  architecturally plumbing (a React-context seam, not a visual
  component) — until / unless it moves into `lib/focus/`, this
  is the single legitimate `lib/ → components/` edge.
- `lib/voice/adapters/serverTts.ts` calls `fetch()` directly to
  consume the `/api/voice/speak` streaming response. The `api/`
  client models JSON request/response with the `Loadable<T>`
  envelope, which does not fit a streaming audio body. This is the
  single legitimate `fetch()` outside `src/lib/api/`.

Adding a third exception is a code-review reject; either grow the
`api/` surface (a new per-domain module, or a streaming variant of
`request<T>` in `_client.ts`) to cover the new case or open the
discussion about moving the context surface out of `components/`.

## Conventions

- **Hooks live in `lib/hooks/` as `useFoo.ts` files.** Each hook
  file exports one hook (plus its types). A new cross-surface
  hook lands here and is re-exported from `hooks/index.ts`.
  Voice-internal hooks may live under `lib/voice/`.
- **Pure helpers live in `lib/util/` as lowercase noun files.**
  No React, no fetch. A util that grows React or fetch dependencies
  has outgrown `util/` and should be reshaped (into `hooks/`, into
  `api/`, or into a new scoped subfolder under `lib/`).
- **Tests live alongside the file under test**
  (`util/greeting.test.ts`, `appearance/index.test.tsx`,
  `util/localPermissions.test.ts`, `hooks/useWakeupGreeting.test.ts`).
- Each per-domain module under `api/` exports one function per
  endpoint, named after the endpoint family (`fetchInbox`,
  `applyToJob`, `prepareGmailSend`), and `api/index.ts` composes
  them into the `api.<domain>.*` object callers import.
- The `Loadable<T>` envelope from `api/_client.ts` (re-exported by
  `api/index.ts`) is the canonical shape for "data + loading +
  error" in hooks; do not redeclare a local variant.
- **Prefer barrel imports over deep imports.** Inside a single
  consumer file, stay consistent — either `from "@/lib/util"` for
  every util import or deep imports throughout, not a mix.

## Common mistakes to avoid

- Caching an approval token or session secret in `localStorage`.
  Forbidden — see frontend `CLAUDE.md` Common Mistakes.
- Reaching `import.meta.env` or a hard-coded backend URL outside
  `api/_client.ts`. The base URL is resolved in one place
  (`buildUrl` / `BACKEND_BASE`).
- Letting a hook silently swallow an error envelope. The
  `Loadable<T>` `error` field is the rendering contract; a hook
  that catches and discards is the bug.
- Adding a loose `.ts` file at `lib/` root. New code lives under
  one of the scoped subdirectories (`api/`, `util/`, `hooks/`,
  `appearance/`, `voice/`) — or in a new subdirectory with its
  own rationale.
