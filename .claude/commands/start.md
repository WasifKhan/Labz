---
description: Begin a new Labz session — load the operating context, classify the request, and route to the right specialist agent(s).
---

# /start

Use at the **beginning of any non-trivial session**. This bootstraps
the Claude Code orchestration loop for Labz.

## What it does

1. Read [`CLAUDE.md`](../../CLAUDE.md) (root).
2. Read the nearest scoped `CLAUDE.md` if the request points at a
   specific area.
3. Skim [`docs/architecture/system-overview.md`](../../docs/architecture/system-overview.md)
   and [`docs/architecture/agent-roster.md`](../../docs/architecture/agent-roster.md).
4. Invoke `principal-orchestrator` to classify the request and produce
   a routing plan.
5. Surface assumptions and open questions **before** any code is
   written.

## When to use

- Any task that is not a trivial typo / one-line doc fix.
- Any task that touches more than one directory.
- Any task that mentions integrations, credentials, personal data,
  alerts, approvals, audit, or external side effects.

## Agents involved

- `principal-orchestrator` (always).
- `security-privacy-engineer` if the request touches anything in
  `docs/security/`, `docs/risk-model/`, or `docs/memory/`.

## Expected final response

A short block:

- Classification (one line).
- Risk read (one line; cite the risk class if applicable).
- Routing plan (numbered, one specialist per step).
- Assumptions (bulleted).
- Next step proposed.
