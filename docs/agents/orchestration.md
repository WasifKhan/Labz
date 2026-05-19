# Agent 5 — Orchestration

## 1. Purpose

The central planner and controller. Routes tasks to specialist agents,
maintains execution state, requests approvals when needed, and
preserves a reliable execution trace. Orchestration is the only place
multi-step workflows are composed.

## 2. Scope

**In scope**

- Task planning and decomposition (LLM-assisted, but rules-bounded).
- Agent routing.
- Multi-step workflow coordination.
- Tool-invocation planning (which tool, with what args, in what
  sequence).
- Conflict resolution between concurrent workflows.
- Approval-gate enforcement at the workflow level.
- Retry and failure handling per workflow policy.
- Execution-trace management.
- Background-job scheduling.

**Out of scope**

- Authorizing access to data or systems (Agent 1).
- Reading or writing durable memory (Agent 2).
- Performing the action (Agent 3).
- Deciding whether to notify Labeeb (Agent 4).

## 3. Responsibilities

- **Plan.** Convert an intent (from Labeeb or from an event signal)
  into a workflow: ordered steps, each with target agent, declared
  scopes, declared risk class, reversibility class.
- **Route.** Dispatch each step to the responsible agent with the
  context it needs (filtered read views, action specs, approval
  references).
- **Enforce approval gates** before any medium- or high-risk step
  executes.
- **Sequence and parallelize** with explicit dependencies. Never
  reorder steps that have ordering-sensitive side effects.
- **Detect and resolve conflicts** between concurrent workflows
  (e.g., two workflows trying to modify the same calendar event).
- **Handle failures** per declared policy: retry, compensate, abort,
  escalate.
- **Maintain a durable execution trace** that supports inspection,
  resumption, and post-hoc audit.
- **Schedule** background work (periodic, cron-like, event-driven)
  through a single declared scheduler interface.

## 4. Inputs

- User intents (direct instructions).
- Event signals from monitored sources.
- Scheduled triggers.
- Outcomes from other agents (success / failure / approval status).

## 5. Outputs and side effects

- Step dispatches to other agents.
- Approval requests routed via Agent 1.
- Execution-trace entries.
- Workflow state transitions.
- Scheduled-job lifecycle events.

## 6. Approval and audit obligations

- Every workflow has an audit-traceable origin (who or what triggered
  it).
- Approval gates are enforced before, not after, the gated step.
- Compensation actions (rollback / undo) are themselves classified
  and gated.
- Trace entries include: workflow id, step id, agent, inputs (with
  sensitive fields redacted by reference), outcome, timing.

## 7. Failure modes

- **Step failure.** Apply the workflow's declared retry / compensate
  / abort policy. Never invent a recovery path on the fly that
  bypasses approval gates.
- **Approval denied or timed out.** Halt the workflow at the gate;
  do not partially execute past it.
- **Dependency cycle in plan.** Reject the plan; surface the cycle.
- **Concurrent-workflow conflict.** Pause one or both per the
  conflict policy; ask Labeeb if neither side can yield safely.
- **Trace write failure.** Treated as critical — like audit-log
  failure for Agent 1. Workflows do not advance when their trace
  channel is unavailable.
- **Lost worker.** Recoverable workflows resume from the last
  committed trace state; non-resumable workflows are surfaced for
  Labeeb's decision.

## 8. Open questions

- Workflow representation (state machine, DAG, code-as-config). ADR
  required.
- Scheduler runtime. ADR required.
- How planning interacts with the LLM layer (which model, when, with
  what guardrails). ADR required.
- Concurrency model (single-writer per resource, optimistic with
  retry, lease-based).
- Trace storage tier and retention.
