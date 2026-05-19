# Docs — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../CLAUDE.md). Read it first.
Owned by [`docs-memory-maintainer`](../.claude/agents/docs-memory-maintainer.md)
and (for new decisions) [`product-architect`](../.claude/agents/product-architect.md).

## Purpose

This tree is Labz's **durable operating memory** — specs, policies,
contracts, and decisions that every future implementer and every
Claude Code session must respect.

## Hard rules (from root §8)

1. Update durable docs only when a **stable, reusable decision** has
   been made — a spec, a policy, an architectural rule, a contract.
2. **Do not** write into these docs:
   - Temporary task notes.
   - Step-by-step session logs.
   - Speculative implementation details without an ADR.
   - Code-level notes that belong next to the source.
3. Reversible or experimental decisions go in an ADR with status
   `Proposed`, not as a direct edit to a contract spec.
4. Cross-agent contracts described in one spec must be described
   symmetrically in the counterpart spec.
5. A scoped `CLAUDE.md` must not contradict the root `CLAUDE.md` or
   a sibling `CLAUDE.md`.

## Map of the tree

- [`architecture/`](./architecture/) — System overview, planes,
  agent roster.
- [`agents/`](./agents/) — Specifications for the 5 runtime agents.
- [`integrations/`](./integrations/) — Spec template and per-source
  specs (none active yet).
- [`risk-model/`](./risk-model/) — Action-risk classification and
  approval gates.
- [`security/`](./security/) — Threat model, secrets, retention,
  audit log.
- [`memory/`](./memory/) — Memory layers and rules.
- [`workflows/`](./workflows/) — Human-in-the-loop and related.
- [`adr/`](./adr/) — Architectural Decision Records.
- [`product/`](./product/) — Product vision and UX design notes.
- [`agentic-workflow/`](./agentic-workflow/) — How Claude Code
  develops Labz (rosters, commands, workflow loop).
- [`context/`](./context/) — Living context: open questions,
  glossary.

## Coherence checks the maintainer runs

- Every accepted ADR is linked from every doc whose content depends
  on it.
- Open questions in [`./context/open-questions.md`](./context/open-questions.md)
  reference an ADR id when one has been opened.
- A change that updates an agent's behavior also updates its spec.
- A change that touches security / risk / retention also updates
  the threat model and the relevant policy doc.

## What does NOT belong here

(Restated for emphasis.)

- Personal data of any kind, even as an example. Use clearly
  invented, labeled placeholders.
- Credentials, tokens, scopes that contain secrets.
- Vendor or library names, until an ADR has fixed them.
- A "future ideas" dump. Future ideas become specs only when
  decided.
