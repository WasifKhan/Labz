# Development Workflow

The loop that every non-trivial change runs through.

```
understand → route → plan → implement → validate → review → document
```

The `.claude/commands/` directory provides one command per step
after `understand` (which has no command — it's the act of reading
`CLAUDE.md` and the relevant specs).

## The loop, step by step

### 1. Understand

Read [`/CLAUDE.md`](../../CLAUDE.md). Read the nearest scoped
`CLAUDE.md`. Read the relevant spec(s) under `docs/`. **Do not skip
this.** Most failures downstream trace back to skipping it.

### 2. Route — `/start`

Invoke the [`principal-orchestrator`](../../.claude/agents/principal-orchestrator.md)
to classify the request, identify the risk, surface assumptions, and
pick the specialist agent(s). No code yet.

### 3. Plan — `/plan`

Produce a concrete plan: files that will change, contracts that will
be touched, tests that will be added, validation steps that will
run, open questions that must be resolved first. If a decision is
missing (language, framework, scope, schema), stop and route to
[`product-architect`](../../.claude/agents/product-architect.md) for
an ADR.

**Wait for Labeeb's approval** before implementing.

### 4. Implement — `/implement`

Route to the specialist(s) named in the plan. Each specialist writes
in its own directory. The [`qa-test-engineer`](../../.claude/agents/qa-test-engineer.md)
writes tests as the change lands, not after. Contract changes go
through `product-architect` **before** the code that implements
them.

### 5. Validate — `/validate`

Run lint, type-check, tests, contract checks, and the safety-
critical assertions appropriate to the change. Report what was
*actually* run.

### 6. Review — `/review`

Invoke [`code-reviewer`](../../.claude/agents/code-reviewer.md) on
the diff. If the change touches security/risk areas, also invoke
[`security-privacy-engineer`](../../.claude/agents/security-privacy-engineer.md).
A non-approve verdict routes back to `/implement` with findings.

### 7. Document — `/update-memory`

Update the `docs/` tree and any nested `CLAUDE.md` whose conventions
shifted. File an ADR (status `Proposed`) for any reversible /
experimental decision the change embodies.

### Optional: Ship — `/ship-check`

For any change destined for deployment, run the pre-ship checklist
before promoting.

## Discipline

- **No skipping.** The loop is not a suggestion. Validate, review,
  and document are not optional even when "the change is small".
- **One specialist per directory.** Frontend code is written by
  `frontend-engineer`, runtime code by `agent-runtime-engineer`,
  etc. Cross-directory edits trigger a re-route.
- **Specs change before code.** A contract change without a spec
  update is an incomplete change.
- **Push back early.** Surface ambiguity, risk, and missing
  decisions before writing code. The orchestrator is responsible
  for this.

## What "done" requires

For any non-trivial change:

- [x] Plan approved.
- [x] Code matches the plan.
- [x] Tests written and run; safety-critical paths covered.
- [x] `code-reviewer` approved.
- [x] `security-privacy-engineer` approved if triggered.
- [x] Specs and nested `CLAUDE.md` updated where the change shifted
      a contract or convention.
- [x] No `CLAUDE.md` §5 or §12 line crossed.
