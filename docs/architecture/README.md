# Architecture

High-level conceptual architecture. No language, framework, cloud
provider, persistence layer, queue, or deployment target has been
chosen — see [`../adr/0001-decisions-deferred.md`](../adr/0001-decisions-deferred.md).

## Contents

- [`system-overview.md`](./system-overview.md) — The four planes
  (Permission/Identity, Context/Memory, Action/Execution,
  Monitoring/Orchestration) and the flow shape across them.
- [`agent-roster.md`](./agent-roster.md) — One-line summary of the
  five conceptual agents and their interaction rules. Full specs
  live in [`../agents/`](../agents/).
