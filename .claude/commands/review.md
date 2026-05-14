---
description: Final multi-axis code review before declaring a change complete. Mandatory for any non-trivial change.
---

# /review

Use after `/validate` is green. This is the last gate before "done".

## What it does

1. Invoke `code-reviewer` on the diff.
2. If the diff touches any of the security-trigger areas (auth,
   secrets, audit, retention, risk classification, approval gates,
   data classes, prompt-injection-prone paths, new external
   actions), also invoke `security-privacy-engineer`.
3. Both reviewers produce a verdict.
4. If either is **changes-requested** or **blocked**, route back to
   `/implement` with the findings.
5. Only when both approve is the change considered ready.

## Review axes (from `code-reviewer`)

1. Correctness.
2. Scope discipline.
3. Spec conformance.
4. Security alignment.
5. Simplicity.
6. No invention.
7. Test honesty.
8. Doc currency.

## Agents involved

- `code-reviewer` (always).
- `security-privacy-engineer` (when triggered by area).

## Expected final response

- Verdict from each reviewer.
- Findings tagged by axis.
- Next command: `/update-memory` if the change touched a contract or
  introduced a durable convention; otherwise the change is ready.
