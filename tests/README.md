# tests/

**Cross-cutting** tests only — flows that span subsystems (frontend →
backend → runtime → integration). Most tests live next to the code
they cover.

## What lives here

- End-to-end tests that exercise full workflows.
- Contract conformance suites that pull shared types from
  [`../packages/`](../packages/) and assert frontend ↔ backend ↔
  runtime alignment.
- Safety-critical flow tests that span agents (approval flows, audit
  invariants across the pipeline, revocation propagation).

## What does NOT live here

- Unit tests → next to their source.
- Integration tests internal to one subsystem → that subsystem.
- Live third-party calls. Ever. Use recorded fixtures.
- Personal data. Use clearly-invented, labeled fixtures.

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
