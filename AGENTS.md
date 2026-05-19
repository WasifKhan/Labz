# Labz — Codex Operating Context

This file is the Codex-native entrypoint for the Labz repository. It is
repo-local by design: Labz-specific operating rules must live here, in scoped
`CLAUDE.md` files, or in `docs/`, not in global Codex memory.

The root `CLAUDE.md` remains the full operating constitution. This file keeps
Codex aligned with it without duplicating every rule.

Repo-local Codex support files:

- `.codex/hooks.json` and `.codex/hooks/` define soft Codex prompt hooks.
- `.codex/agents/*.toml` mirrors the Labz development-agent roster in
  Codex-native format.
- `.agents/skills/source-command-*` mirrors the Labz source-command workflow
  as repo-local skills.

## Conflict Order

1. System, developer, and current-session user instructions.
2. This `AGENTS.md`.
3. Root `CLAUDE.md`.
4. Scoped `CLAUDE.md` files covering the changed directory.
5. Existing ADRs, specs, and docs under `docs/`.
6. Existing code and safe architectural inference.

If a request conflicts with `CLAUDE.md` safety, permissioning, or hard
prohibition rules, surface the conflict and pause.

## Required Startup For Labz Work

Before making code, documentation, configuration, or deployment changes:

1. Read `CLAUDE.md`.
2. Read the nearest scoped `CLAUDE.md` for every directory being changed.
3. Read the relevant ADRs, specs, or deployment docs under `docs/`.
4. Check active-state memory at
   `~/.claude/projects/-Users-labeeb-Labz/memory/MEMORY.md` when the task could
   touch current product preferences, UX conventions, workflow state, or recent
   accepted decisions.

Read only what the task needs after the required startup. Do not preload the
entire docs tree unless the task genuinely spans it.

## Workflow

Default non-trivial Labz work follows the existing Claude development loop:

`/start -> /plan -> /implement -> /validate -> /review -> /update-memory`

Codex cannot rely on Claude slash commands being executed automatically, so
mirror their intent:

- Classify scope, risk, assumptions, and touched files before edits.
- For substantial work, plan before editing unless Labeeb explicitly asks for
  immediate implementation.
- Keep changes scoped to the routed area and existing contracts.
- Validate with the affected tests, type checks, builds, or browser checks.
- Review the diff for correctness, scope discipline, security alignment,
  documentation drift, and honest test coverage.
- Update durable docs only for stable, reusable decisions or contract changes.

For trivial typo fixes or one-line documentation changes, edit directly and
state why the full loop was unnecessary.

## Memory Boundaries

Labz has three distinct memory surfaces:

- **Constitutional repo memory:** `CLAUDE.md`, scoped `CLAUDE.md`, and stable
  docs/ADRs. Use this for product rules, safety rules, architecture, and
  durable conventions.
- **Active-state memory:** `~/.claude/projects/-Users-labeeb-Labz/memory/`.
  Use this as a short index of current preferences and recent accepted
  decisions. Do not treat it as a substitute for specs.
- **Global Codex memory:** not for Labz-specific rules. Do not add Labz project
  conventions, Labz workflow rules, or Labz architecture facts to
  `~/.codex/memories/`. Global memory is only for cross-project user
  interaction preferences.

If Labeeb asks to "remember" something Labz-specific, route it to the appropriate
repo-local surface: active-state memory for current preferences, or docs/ADRs
for durable product decisions.

Repo-local `.codex/` and `.agents/` files are allowed because they travel with
Labz and do not affect other projects. Global Codex memory must remain
cross-project only.

## Non-Negotiables

- Labz is AI Labeeb; "Labz" is the casual name for AI Labeeb.
- The human user is real Labeeb, and Labz has exactly one user: Labeeb.
- Personal data access is permissioned and auditable.
- External actions obey the risk model and approval gates.
- Do not invent integrations, scopes, vendors, schemas, credentials, users, or
  data sources.
- Do not store secrets, OAuth tokens, refresh tokens, private keys, or
  passwords in the repository.
- Preserve the home-screen constitution and Focus Panel architecture.
- Public hosting remains frontend-on-Vercel, backend-on-persistent-host unless
  an accepted ADR supersedes ADR-0022.

Use root `CLAUDE.md` as the authority for the complete wording of these rules.
