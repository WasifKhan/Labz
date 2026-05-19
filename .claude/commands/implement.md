---
description: Execute an approved plan: write code, write tests, keep the change small and on-scope.
---

# /implement

Use only **after** `/plan` has produced a plan Labeeb has approved.

## What it does

1. Route the work to the specialist(s) named in the plan
   (`frontend-engineer`, `backend-engineer`, `agent-runtime-engineer`,
   `integration-engineer`, `devops-infra-engineer`).
2. Each specialist writes code in **its own directory only**. Cross-
   directory edits trigger a re-route through
   `principal-orchestrator`.
3. The `qa-test-engineer` writes tests as the change lands, not
   after.
4. If a contract changes, the `product-architect` updates the spec
   **before** the code that implements it.
5. No declaration of "done" until `/validate` and `/review` pass.

## When to use

- Right after `/plan` is approved.

## Discipline

- **Scope:** touch only what the plan named.
- **Simplicity:** prefer the boring, obvious solution.
- **No invention:** no integrations, schemas, scopes, vendors,
  languages, or frameworks that aren't in an accepted ADR.
- **Approval gates:** never bypass them, even "temporarily for
  development".
- **Audit-log writes** land in the same change as the action they
  describe.

## Agents involved

- The specialist(s) named in the plan.
- `qa-test-engineer` in parallel.
- `product-architect` for any contract update.

## Expected final response

- Files changed (grouped by specialist).
- Tests added.
- The next command to run (`/validate`).
