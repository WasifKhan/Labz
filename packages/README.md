# packages/

Shared contracts, types, and small utilities consumed by multiple
top-level directories.

## What lives here

- [`contracts/`](./contracts/) — TypeScript request / response shapes
  shared between `apps/backend/` and `apps/frontend/`. Wired via a
  `file:` dependency from each app's `package.json`. Future
  consumers import the same package once a second runtime or connector
  boundary exists.
- Shared validation schemas, once they have more than one consumer.
- Cross-cutting small utilities that genuinely belong in more than
  one place.

## What does NOT live here

- Business logic of any kind — that has an owning directory.
- Integration-specific provider code → [`../apps/backend/src/providers/`](../apps/backend/src/providers/).
- UI components → [`../apps/frontend/`](../apps/frontend/).
- Runtime agent internals → [`../runtime/`](../runtime/).

## Discipline

A new package needs a real second consumer to justify existing. A
package with one consumer is a misplaced module.

The packaging mechanism remains intentionally lightweight (local
`file:` paths) until an ADR justifies introducing a monorepo tool.
See [`../docs/adr/0002-foundation-stack.md`](../docs/adr/0002-foundation-stack.md).
