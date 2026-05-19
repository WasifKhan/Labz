# Tests — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../CLAUDE.md). Read it first.
Owned by [`qa-test-engineer`](../.claude/agents/qa-test-engineer.md).

## Purpose

Cross-cutting tests. The single suite that proves the seams between
subsystems (frontend, backend, runtime, integrations) actually align.

## Hard rules

1. **No live third-party calls.** Recorded fixtures only.
2. **No real personal data.** Fixtures are invented, labeled, and
   discoverable as fake.
3. **Safety-critical paths get coverage**, no exceptions:
   - Risk classification correctness.
   - Approval-gate enforcement (required, recorded, expires,
     revocable).
   - Audit-log production (every external action, every
     Sensitive-memory write).
   - Memory source-attribution and retention.
   - Revocation propagation.
   - Workflow resumption after process restart.
4. **A test that's hard to write is a finding**, not an excuse to
   skip. Surface it as an open question.
5. **A green build is not a passed test.** Be specific in the
   report about what ran and what didn't.

## Allowed responsibilities

- Cross-subsystem end-to-end flows.
- Contract conformance against shared `packages/` types.
- Safety-critical flow tests that span agents.

## Out of scope here

- Single-subsystem unit and integration tests (next to the source).
- Performance benchmarks (own surface; not started).

## Common mistakes to avoid

- Asserting only on happy-path output and not on the audit-log
  entries the path is supposed to produce.
- A "skip on CI" annotation on a safety-critical test.
- Fixture data that looks plausibly real and could be confused with
  Labeeb's actual content.
- Mocking the approval gate so the test passes without it.

## Validation expectations

- The whole suite runs in CI on every change.
- A run report lists pass / fail / skipped counts and names the
  safety-critical paths actually exercised.
