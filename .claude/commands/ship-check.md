---
description: Pre-deploy checklist for a change destined for any environment Labeeb uses. Verifies CLAUDE.md §12 blockers, secrets hygiene, audit coverage, rollback, and monitoring.
---

# /ship-check

Use **before** any change is deployed beyond a development context.

## Hard blockers (any failure halts the ship)

1. **CLAUDE.md §12 review.** Does this change introduce any of the
   blocked-without-explicit-authorization capabilities (send,
   delete, post, apply, modify-calendar, read-private-streams,
   account-settings-change, share-personal-data, purchase, secret
   storage, auto-running external-action workers)? If yes, the
   change does not ship without a fresh, written authorization
   from Labeeb referencing this section.
2. **Secrets hygiene.** No tokens, keys, refresh tokens,
   credentials, or personal-data fixtures committed. Secrets scan
   passes.
3. **Audit coverage.** Every new external-action path and every new
   Sensitive-memory write produces an audit entry. Verified with
   tests.
4. **Approval gates.** Every new medium- or high-risk action goes
   through the approval flow. Verified with tests.
5. **Rollback.** The change is reversible, or its irreversibility
   is documented and Labeeb-acknowledged.
6. **Validation.** `/validate` is green on the head being shipped.

## Soft checks (block if unresolved)

- Threat model updated if a new integration class, data class,
  surface, or action capability landed.
- Specs in `docs/` match the implementation.
- Monitoring / alerting plan exists for any new background workers.
- Standing approvals on the shipping environment are reviewed and
  scoped.

## Agents involved

- `security-privacy-engineer` on every ship-check.
- `devops-infra-engineer` for the rollback + monitoring checks.
- `docs-memory-maintainer` for the spec / threat-model currency
  check.

## Expected final response

- Hard blockers: pass / fail with line item.
- Soft checks: pass / changes-requested per item.
- Go / no-go.
- If no-go, the single most important fix.
