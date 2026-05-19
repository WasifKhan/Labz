# Agents — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../../CLAUDE.md). Read it first.

## Scope of this directory

Each file here is the **specification** for one conceptual agent in the
Labz system. Specs are the contract; code is the implementation.

## Rules for editing agent specs

1. **The contract changes here first.** If you need to change what an
   agent does, edit the spec before the code. A PR that changes
   behavior without updating the spec is incomplete.
2. **Specs describe responsibilities, inputs, outputs, side effects,
   risk profile, and failure modes** — not implementation details.
   No language, framework, library, or schema names unless an ADR has
   chosen them.
3. **No inventing capabilities.** If a responsibility hasn't been
   approved, don't write it into a spec to "future-proof" the design.
4. **Approval and audit boundaries are non-negotiable.** Any agent that
   touches external systems or writes durable memory must route
   through Identity/Permissioning/Security. A spec that bypasses this
   is a bug.
5. **Cross-agent contracts** (one agent calls another) must be
   described symmetrically in both specs. Don't leave one side stale.
6. **Failure modes are mandatory.** Every spec section that describes
   an action must describe how that action can fail and what happens
   then.

## What a good spec looks like

- Clear scope and out-of-scope statements.
- Enumerated responsibilities with risk class where relevant.
- Inputs Labz must be authorized to read.
- Outputs / side effects, including audit-log obligations.
- Approval gates the agent must respect.
- Failure modes and recovery posture.
- Open questions, with an ADR pointer when one exists.

## What does NOT belong in a spec

- Code.
- Snippets of credentials, tokens, or scopes containing secrets.
- Step-by-step engineering plans (those belong in issues / ADRs).
- Vendor or library choices, until an ADR has fixed them.
