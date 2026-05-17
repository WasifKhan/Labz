# frontend lib/ — Scoped Claude Operating Context

Inherits from [`../../CLAUDE.md`](../../CLAUDE.md) (frontend) and the
root [`../../../../CLAUDE.md`](../../../../CLAUDE.md). Read those first.

## Contract

The frontend's API + utility layer. Everything that is **not** a React
component or a CSS file lives here: the API client (`api/`), hooks
(`useFoo`), pure helpers (`format.ts`, `mime.ts`, `sanitize-html.ts`,
`keyboard.ts`), client-side identity (`auth.ts`, `sessionId.ts`),
greeting / appearance state, and the voice + jobs sub-layers.

The `api/` directory is the **single fetch boundary** — every backend
call (and every error-envelope shape) flows through it. Per
[ADR-0036](../../../../docs/adr/0036-frontend-api-helper-split.md),
`api/` is a directory of per-domain fetch-helper modules
(`google.ts`, `jobs.ts`, `banking.ts`, …) that share a single
internal `_client.ts` (`request<T>`, `ApiError`, `Loadable<T>`,
`onUnauthorized`, `buildUrl`, `errorMessage`) and are composed into
the public `api` object by `api/index.ts`. Components and hooks
consume that composed object via `@/lib/api`; no other file in the
repo issues `fetch()` against the backend. A new endpoint is added
to the matching per-domain module under `api/` first, then surfaced
through a hook, then rendered by a component. Adding a second
`fetch()` site inside `api/` outside `_client.ts` is a code-review
reject.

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

- `lib/jobs/applyToJob.ts` imports `useFocus` from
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

- Hooks are `useFoo` and live at the top of `lib/` or under a
  scoped subfolder (`lib/jobs/useApplyToJob.ts`,
  `lib/voice/...`).
- Pure helpers are lowercase noun files (`format.ts`, `mime.ts`,
  `keyboard.ts`, `sanitize-html.ts`).
- Each per-domain module under `api/` exports one function per
  endpoint, named after the endpoint family (`fetchInbox`,
  `applyToJob`, `prepareGmailSend`), and `api/index.ts` composes
  them into the `api.<domain>.*` object callers import.
- The `Loadable<T>` envelope from `api/_client.ts` (re-exported by
  `api/index.ts`) is the canonical shape for "data + loading +
  error" in hooks; do not redeclare a local variant.
- Tests live alongside the file under test
  (`greeting.test.ts`, `appearance.test.tsx`,
  `localPermissions.test.ts`).

## Common mistakes to avoid

- Caching an approval token or session secret in `localStorage`.
  Forbidden — see frontend `CLAUDE.md` Common Mistakes.
- Reaching `import.meta.env` or a hard-coded backend URL outside
  `api/_client.ts`. The base URL is resolved in one place
  (`buildUrl` / `BACKEND_BASE`).
- Letting a hook silently swallow an error envelope. The
  `Loadable<T>` `error` field is the rendering contract; a hook
  that catches and discards is the bug.
