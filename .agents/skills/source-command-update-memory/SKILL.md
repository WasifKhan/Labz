---
name: "source-command-update-memory"
description: "Update Labz durable operating memory after a contract, ADR, spec, risk, integration, or convention change."
---

# source-command-update-memory

Use this skill when the user asks to run the migrated source command
`update-memory`.

## Command Template

1. Invoke `docs-memory-maintainer`.
2. Update repo-local durable memory only when a stable reusable decision,
   contract, safety rule, risk classification, integration scope, retention
   policy, or directory convention changed.
3. Choose the correct surface:
   - `docs/` and ADRs for product/architecture contracts.
   - Scoped `CLAUDE.md` for directory conventions.
   - `~/.claude/projects/-Users-labeeb-Labz/memory/` for active-state
     preferences or recent accepted decisions.
4. Do not add Labz-specific facts to global Codex memory.
5. Report files updated and coherence issues found.
