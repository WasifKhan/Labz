# services/ — Scoped Claude Operating Context

Inherits from [`../../CLAUDE.md`](../../CLAUDE.md) (backend) and the
root [`../../../../CLAUDE.md`](../../../../CLAUDE.md). Read those first.
The per-service inventory is in [`README.md`](./README.md).

## Contract

The business-logic layer. Each `*Service` owns one domain (chat, jobs,
memory, gmail-send, banking, voice, …) and exposes a small typed API
that routes call. Services are where permission checks (`authorize`),
risk classification, approval gating, audit emission, and contract
translation happen — **not** in routes, **not** in providers.

## Allowed imports

- Other services (composition is intentional —
  `JobsService → GoogleService`, `ChatRouterService → GmailSendService`,
  most services → `audit` + `permissions`).
- Providers under `../providers/` for external I/O.
- Repositories and the SQLite handle under `../db/`.
- Typed contracts from `@waz/contracts` and `@waz/risk-model`.
- The Fastify-agnostic logger seam (`services/memory/_logger.ts`
  today; will move to a shared `lib/logger/` when extracted).

## Forbidden imports

- `../routes/` — services are upstream of HTTP, not downstream.
- Direct `fetch()` / vendor SDKs — that's the providers' job. The
  only exception is a service-local stub provider written inline for
  a placeholder integration.
- Any `_underscore.ts` file from outside its own folder.

## Conventions

- One file per service when small (`weather.ts`, `phone.ts`); one
  folder per service when it grows (`services/jobs/`,
  `services/memory/`, `services/google/`, `services/people/`).
- A service folder's intra-folder privates use the `_underscore.ts`
  prefix (`_progress.ts`, `_logger.ts`, `_browser-captcha.ts`).
- Class names: `FooService`, `FooStore`, `FooRepository`. The
  `*Service` suffix is reserved for the public composition seam; an
  internal helper class should not end in `Service`.
- Every public method that performs a side effect either calls
  `audit.append(...)` itself or is wrapped by a caller that does.
  See [`README.md`](./README.md) for the per-service responsibility
  table and the audit-emission expectations.

## Common mistakes to avoid

- Reaching into another service's *private* helper instead of
  calling its public method.
- Writing a new ad-hoc `fetch` / retry / OAuth wrapper inline
  instead of using the provider seam (or the future
  `lib/http/`).
- Skipping the audit append because "this method only reads" — a
  read of sensitive memory still audits (root `CLAUDE.md` §4 / §16).
