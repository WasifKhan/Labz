---
description: Produce a step-by-step implementation plan for a scoped task before any code is written.
---

# /plan

Use after `/start` (or directly when the routing is obvious) to
generate a concrete plan for the next change.

## What it does

1. Re-confirm the scope from the previous routing.
2. Identify every file likely to change.
3. List the contracts (`packages/`, `docs/agents/*`,
   `docs/integrations/*`) that the change must respect or update.
4. Identify the validation steps the change will need (tests, lint,
   type-check, manual verification, security review).
5. Identify any decision that is missing (language, framework,
   scope, schema). If one is missing, **stop** and route to
   `product-architect` for an ADR.
6. Output the plan and **wait** for Labeeb to approve or revise
   before invoking `/implement`.

## When to use

- After `/start` for any non-trivial task.
- Whenever a previously-approved plan needs to be re-scoped.

## Agents involved

- `principal-orchestrator` to compose the plan.
- `product-architect` if any decision is missing.
- `security-privacy-engineer` to pre-review the plan if it touches
  any security/risk path.

## Expected final response

- Files / directories that will change.
- Specs / contracts that will be touched (and whether they will be
  read or updated).
- Tests that will be added or extended.
- Validation steps that will run.
- Open questions that still need an answer before implementation.
