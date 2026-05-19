---
name: "source-command-start"
description: "Run the Labz startup/routing track for a non-trivial request. Loads operating context, classifies scope/risk, and names specialists. Modifies nothing."
---

# source-command-start

Use this skill when the user asks to run the migrated source command `start`,
or when a non-trivial Labz task needs initial routing.

## Command Template

1. Read `AGENTS.md`, root `CLAUDE.md`, relevant scoped `CLAUDE.md`, and any
   directly relevant docs/ADRs.
2. Consult `~/.claude/projects/-Users-labeeb-Labz/memory/MEMORY.md` when current
   product preferences or recent decisions may matter.
3. Invoke `principal-orchestrator`.
4. Return:
   - Classification.
   - Risk read.
   - Scope and assumptions.
   - Routing plan.
   - Completion definition.

This command modifies nothing.
