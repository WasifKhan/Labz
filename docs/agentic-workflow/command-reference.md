# Command Reference

Slash commands live in [`../../.claude/commands/`](../../.claude/commands/).
Each command wraps one step of the development loop.

| Command                                                                | Step in the loop                | Agents invoked                                                  |
|------------------------------------------------------------------------|----------------------------------|------------------------------------------------------------------|
| [`/start`](../../.claude/commands/start.md)                            | Route                            | `principal-orchestrator`, optionally `security-privacy-engineer` |
| [`/plan`](../../.claude/commands/plan.md)                              | Plan                             | `principal-orchestrator`, `product-architect` if needed          |
| [`/implement`](../../.claude/commands/implement.md)                    | Implement                        | Specialist(s) from the plan, `qa-test-engineer` in parallel      |
| [`/validate`](../../.claude/commands/validate.md)                      | Validate                         | `qa-test-engineer`                                                |
| [`/review`](../../.claude/commands/review.md)                          | Review                           | `code-reviewer`, `security-privacy-engineer` if triggered         |
| [`/update-memory`](../../.claude/commands/update-memory.md)            | Document                         | `docs-memory-maintainer`, `product-architect` for ADRs           |
| [`/ship-check`](../../.claude/commands/ship-check.md)                  | Pre-deploy                       | `security-privacy-engineer`, `devops-infra-engineer`, `docs-memory-maintainer` |

## Typical sequences

**New feature touching multiple subsystems**

```
/start → /plan → /implement → /validate → /review → /update-memory
```

**Bug fix scoped to one directory**

```
/start → /implement → /validate → /review
(plus /update-memory if the fix shifted a contract)
```

**New integration**

```
/start → product-architect drafts spec + ADR (Labeeb approves) →
/plan → /implement → /validate → /review → /update-memory
```

**Deployment**

```
/ship-check (after the change is reviewed and merged)
```
