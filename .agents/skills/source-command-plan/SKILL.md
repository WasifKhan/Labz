---
name: "source-command-plan"
description: "Produce a concrete Labz implementation plan before code is written. Modifies nothing."
---

# source-command-plan

Use this skill when the user asks to run the migrated source command `plan`.

## Command Template

1. Re-confirm scope and risk from `source-command-start` or invoke
   `principal-orchestrator` if routing is missing.
2. Identify files likely to change.
3. Identify contracts, ADRs, specs, and scoped `CLAUDE.md` files to respect or
   update.
4. Identify validation commands and review triggers.
5. If a decision is missing, stop and route to `product-architect`.
6. Output the plan and wait for Labeeb approval before implementation unless
   Labeeb explicitly requested immediate implementation.

This command modifies nothing.
