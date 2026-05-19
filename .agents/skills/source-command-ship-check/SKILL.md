---
name: "source-command-ship-check"
description: "Run Labz pre-deploy checks: CLAUDE §12 blockers, secrets hygiene, audit coverage, approval gates, rollback, validation."
---

# source-command-ship-check

Use this skill when the user asks to run the migrated source command
`ship-check`, or before deploying beyond a development context.

## Command Template

1. Invoke `security-privacy-engineer` and `devops-infra-engineer`.
2. Check hard blockers:
   - `CLAUDE.md` section 12.
   - Secrets hygiene.
   - Audit coverage.
   - Approval gates.
   - Rollback path.
   - Validation status.
3. Check soft blockers:
   - Threat model currency.
   - Specs/docs currency.
   - Monitoring/alerting for background workers.
   - Standing approvals review.
4. Return go/no-go and the single most important fix if no-go.
