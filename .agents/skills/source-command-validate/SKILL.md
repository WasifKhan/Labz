---
name: "source-command-validate"
description: "Run Labz validation after implementation: tests, type checks, builds, browser checks, and safety assertions."
---

# source-command-validate

Use this skill when the user asks to run the migrated source command
`validate`.

## Command Template

1. Invoke `qa-test-engineer`.
2. Run validators for affected stacks:
   - Frontend typecheck/build/tests and browser verification for UI changes.
   - Backend typecheck/tests and contract checks for API changes.
   - Fixture tests for integrations.
   - Safety-critical assertions for risk, approval, audit, memory, and
     workflow-resumption paths.
3. Report exactly what ran, what passed, what failed, and what was skipped.
4. If green, proceed to review. If not, route back to implementation.

This command should not modify source except for test artifacts explicitly
required by the validation workflow.
