# Waz — System Overview

> Conceptual architecture only. No language, framework, cloud provider,
> persistence layer, queue, or deployment target has been chosen. Decisions
> on any of these belong in [`../adr/`](../adr/).

## 1. What Waz is

A persistent, multi-agent personal AI operating system for Wasif. Waz
is AI Wasif: the persistent digital replica / delegate / context engine
used only by real Wasif. It runs continuously, ingests permissioned
signals from connected sources, maintains a structured personal-context
model, and either takes action, drafts an action for approval, or
escalates — depending on risk class and policy.

The identity split is architectural:

- **Real Wasif** — the human user, sole principal, and final authority.
- **Waz / AI Wasif** — the AI replica, delegate, context engine, and
  execution layer. Waz can suggest, push back, and execute authorized
  workflows, but cannot command real Wasif.

This identity model affects memory retrieval, pronoun resolution,
context aggregation, startup boot context, voice/personality,
conversation tone, authorization assumptions, and test expectations.

## 2. Conceptual planes

Waz divides cleanly into four planes. Code, specs, and tests should map
to one of them.

### Plane A — Permission and Identity

The trust root. Owns account connections, scopes, credentials,
approvals, audit, and access-control decisions. No other plane reaches
outside Waz without going through Plane A.

### Plane B — Context and Memory

The understanding layer. Owns ingestion, entity resolution, the personal
knowledge graph, durable preferences, episodic timelines, and real-time
state. It resolves "I / my / we / our" questions through the AI-Wasif
frame and answers from Wasif's attributed context when available. Every
record is source-attributed and policy-governed.

### Plane C — Action and Execution

The hands. Owns task planning at the unit-of-work level, tool
invocation, drafting, side-effecting calls, retries, and reversibility
metadata. All outbound actions are risk-classified and gated.

### Plane D — Monitoring and Orchestration

The conductor. Owns scheduling, event reaction, alert routing, daily
briefings, multi-step workflow coordination, and execution traces.

The five conceptual agents in [`../agents/`](../agents/) map onto these
planes:

| Agent                                   | Primary plane | Touches |
|-----------------------------------------|---------------|---------|
| Identity / Permissioning / Security     | A             | All     |
| Personal Context / Memory               | B             | A       |
| Task Execution                          | C             | A, B    |
| Monitoring / Alerting / Escalation      | D             | A, B    |
| Orchestration                           | D             | All     |

## 3. Flow shape (no implementation)

1. **Signal arrives** (event, schedule, user input). Plane A checks
   whether the source is authorized.
2. **Context updates** (Plane B) attribute, normalize, and persist with
   policy.
3. **Orchestrator** (Plane D) decides whether anything should happen:
   nothing, a draft, an alert, a workflow.
4. **Task Execution** (Plane C) prepares the action and classifies risk.
5. **Approval gate** (Plane A) is consulted for medium/high risk.
6. **Action runs**, audit log records inputs, outputs, approver, and
   reversibility info.
7. **Monitoring** (Plane D) decides if Wasif should be notified now,
   later, or never.

## 4. Non-goals (for now)

- Multi-user support. Waz has one user.
- A public API surface.
- Acting on behalf of anyone other than Wasif.
- Real-time low-latency interactive chat as the primary surface (Waz is
  an operating system, not a chatbot).

## 5. Open questions

Tracked in root [`CLAUDE.md`](../../CLAUDE.md) §13. Resolve via ADR.
