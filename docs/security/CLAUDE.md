# Security — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../../CLAUDE.md). Read it first.

## Scope of this directory

Threat model, secrets handling, data retention and privacy policy, and
audit-logging contract for Labz.

## Rules for editing security docs

1. **Security rules in the root `CLAUDE.md` (§5) and in this directory
   are non-negotiable.** A change that weakens any of them requires an
   ADR with status `Accepted` *and* an explicit comment from Labeeb on
   that ADR.
2. **No raw secrets, ever.** Not in code, not in docs, not in examples,
   not in fixtures, not in commit messages, not in tests. Treat
   placeholder-shaped strings (e.g., things resembling tokens) with
   suspicion — they get pattern-scanned by tooling and can leak by
   muscle memory.
3. **Default to deny, default to private, default to ephemeral.** When
   a policy isn't yet decided, choose the safest option until an ADR
   exists.
4. **Audit is a hard requirement, not a feature.** Any path that
   touches external systems or sensitive memory must produce an audit
   entry. A code path that can skip the audit log is a bug.
5. **Retention rules expire data; they do not "consider expiring" it.**
   Implementations must enforce, not advise.
6. **Threat models age.** When integrations, surfaces, or data classes
   change materially, update the threat model in the same change.

## What does NOT belong here

- Specific vendor names, libraries, or product choices, unless an ADR
  has fixed them.
- Personal data examples (use abstract placeholders).
- Step-by-step incident-response runbooks (those belong with operations
  once that surface exists).
