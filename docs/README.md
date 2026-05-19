# Labz — Documentation Index

This directory is Labz's **durable operating memory**. Files here describe
stable decisions, contracts, and policies that every Claude session and
every future implementer must respect. See the root
[`CLAUDE.md`](../CLAUDE.md) for the global rules and the scoped
[`./CLAUDE.md`](./CLAUDE.md) for rules specific to editing the docs tree.

## Map

- [`architecture/`](./architecture/) — System overview, conceptual diagrams,
  agent roster, data flow at a high level.
- [`agents/`](./agents/) — Specifications for each conceptual **runtime**
  agent in the Labz system. Scoped [`CLAUDE.md`](./agents/CLAUDE.md) applies.
- [`security/`](./security/) — Threat model, secrets handling, privacy and
  retention policy, audit logging. Scoped
  [`CLAUDE.md`](./security/CLAUDE.md) applies.
- [`integrations/`](./integrations/) — How external accounts and data
  sources are connected, scoped, and revoked. Scoped
  [`CLAUDE.md`](./integrations/CLAUDE.md) applies. Implementation code
  for authorized connectors currently lives in
  [`../apps/backend/src/providers/`](../apps/backend/src/providers/).
- [`risk-model/`](./risk-model/) — Action-risk classification and approval
  gates.
- [`memory/`](./memory/) — Memory architecture and policies (durable,
  episodic, operational, sensitive).
- [`workflows/`](./workflows/) — Human-in-the-loop, approvals, audit, and
  background execution patterns.
- [`adr/`](./adr/) — Architectural Decision Records. The only place that
  changes a "should we" question into a "we did".
- [`product/`](./product/) — Product vision and UX design notes.
- [`agentic-workflow/`](./agentic-workflow/) — How Claude Code develops
  Labz: development-agent roster, slash-command reference, and the
  understand → /start → /plan → /implement → /validate → /review →
  /update-memory loop. Distinct from `agents/` (which specifies the
  runtime agents Labz itself runs).
- [`context/`](./context/) — Living context (open questions; future
  glossary).

## What does NOT belong here

- Session logs.
- Personal data of any kind.
- Credentials, tokens, scopes containing secrets.
- Speculative future features without an ADR.
- Code-level implementation notes (those belong next to the code).
