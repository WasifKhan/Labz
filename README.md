# Waz

Waz is a persistent personal AI operating system designed to act as Wasif's
always-on digital delegate, context engine, and task-execution layer.

Waz is **not** a chatbot. It is a multi-agent personal AI operating system with
durable memory, secure integrations, background workers, event-driven
ingestion, human-in-the-loop approval, proactive alerting, and auditable task
execution.

## Status

This repository is in **foundation mode**. No integrations, no credentials,
no agents, no automation have been built yet. Only the architectural,
security, and Claude-operating context that future implementation must
respect.

## Where to look first

- [`CLAUDE.md`](./CLAUDE.md) — Root operating context. **Every Claude session
  working on Waz must read this first.**
- [`docs/`](./docs/) — Durable architecture, agent specifications, security
  and privacy policy, integration patterns, action-risk model, memory model,
  approval and audit workflows, and ADRs.

## Guiding principle

> Waz should know enough about Wasif's life to be genuinely useful, but every
> sensitive action must be permissioned, auditable, reversible where
> possible, and aligned with Wasif's explicit intent.
