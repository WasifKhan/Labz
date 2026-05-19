---
name: "source-command-implement"
description: "Execute an approved Labz plan: write code/docs/config/tests, keep scope tight, then prepare for validation."
---

# source-command-implement

Use this skill when the user asks to run the migrated source command
`implement`, or when Labeeb explicitly asks Codex to implement an approved
plan.

## Command Template

1. Reuse the approved plan. If none exists and the task is not trivial, route
   back through `source-command-plan`.
2. Dispatch the named specialist(s):
   - `frontend-engineer` for `apps/frontend/`.
   - `backend-engineer` for `apps/backend/`.
   - `agent-runtime-engineer` for `runtime/`.
   - `integration-engineer` for `integrations/`.
   - `devops-infra-engineer` for deployment/infra.
   - `product-architect` for spec/ADR-first contract changes.
3. Keep each specialist inside its ownership boundary.
4. Add or update tests appropriate to risk and blast radius.
5. Report files changed and the next validation command.

Do not declare done until validation and review pass.
