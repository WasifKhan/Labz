---
description: Update the docs/ tree and nested CLAUDE.md files to reflect a contract change, new convention, or accepted decision. Use when a change shifts something durable.
---

# /update-memory

Use after `/review` when the change altered something the docs tree
needs to remember. This is the only sanctioned way to update Labz's
durable operating memory.

## When it applies

- An agent contract changed → update `docs/agents/<agent>.md`.
- An integration scope, action, or risk class changed → update
  `docs/integrations/<integration>.md`.
- A risk classification or approval gate changed → update
  `docs/risk-model/`.
- Audit, secrets, retention, or threat model changed → update
  `docs/security/`.
- An architectural decision was made → file an ADR under
  `docs/adr/`, status `Proposed`.
- A new convention emerged in a directory → update its `CLAUDE.md`.
- An open question was resolved → update
  `docs/context/open-questions.md`.

## When it does NOT apply

(Per `CLAUDE.md` §8 — these are out of scope for the docs tree.)

- Session logs.
- Temporary task notes.
- Speculative future features without an ADR.
- Code-level notes that belong next to the source.

## Agents involved

- `docs-memory-maintainer` does the writes.
- `product-architect` if an ADR is needed.

## Expected final response

- Files updated, one line each, with the contract change they
  reflect.
- ADR opened (if any), with status `Proposed` and the deciders
  named.
- Coherence findings: any sibling doc that's now stale and the fix
  applied or proposed.
