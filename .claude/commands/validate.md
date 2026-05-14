---
description: Run the validation suite for a change — type-check, lint, tests, contract checks, safety-critical assertions — and report results honestly.
---

# /validate

Use after `/implement` and before `/review`. This command does not
modify code; it runs the change against the validation surface.

## What it does

1. Run the formatter / linter / type-checker appropriate to the
   stack(s) the change touched.
2. Run unit, integration, and contract tests for the affected
   subsystem(s).
3. For runtime / integration / security-touching changes, run the
   mandatory test categories from
   [`.claude/agents/qa-test-engineer.md`](../agents/qa-test-engineer.md):
   - Risk classification.
   - Approval-gate enforcement.
   - Audit-log production.
   - Memory attribution and retention.
   - Workflow resumption.
4. For UI changes, exercise the affected surface in a real browser
   and report what was actually loaded.
5. For integration changes, run the recorded-fixture tests; **never**
   hit live third-party accounts in CI.

## Reporting rules

- Report what was actually run, not what was intended.
- A green type-check is not a passed test. Be specific.
- If a test was skipped, say why.
- Any safety-critical path without coverage is a finding, not a
  footnote.

## Agents involved

- `qa-test-engineer` runs the suite and reports.

## Expected final response

- Commands run.
- Pass / fail / skipped counts.
- Safety-critical paths exercised (named).
- Gaps and the recommended fix.
- Next command (`/review`) if green, or back to `/implement` if not.
