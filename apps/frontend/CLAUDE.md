# Frontend — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../../CLAUDE.md). Read it first.
Owned by [`frontend-engineer`](../../.claude/agents/frontend-engineer.md)
and (for design decisions) [`designer-ux-engineer`](../../.claude/agents/designer-ux-engineer.md).

## Purpose

Waz's user-facing surface. Everything Wasif sees, taps, or types into
lives here.

## Hard rules

1. **Stack is fixed by ADR-0002.** React 18 + Vite 5 + TypeScript 5.
   No router and no state library have been added yet — either one
   requires its own ADR. If a request implies a change to any of
   these, stop and route to `product-architect`.
2. **No direct calls to third-party services from the browser.**
   The browser talks only to `apps/backend/`.
3. **No credentials, tokens, or API keys in client code.** Ever.
4. **No personal-data hard-coding.** Examples in code use clearly
   invented, labeled, non-real data.
5. **Consume typed contracts from `packages/`.** Hand-rolled request
   shapes are a bug.
6. **Accessibility is mandatory.** Keyboard, focus order, ARIA, color
   contrast — every component, not "in a later pass".
7. **Destructive UI actions** (delete, send, post, apply) surface an
   approval prompt that shows the actual payload. Never bypass an
   approval gate "for development convenience".
8. **Attention discipline.** Alerts and briefings respect the
   monitoring spec; the UI is not a louder spam channel.
9. **Waz-centered home layout
   ([ADR-0007](../../docs/adr/0007-wasif-first-identity.md)).** The
   home page is a personal command surface for Wasif, not a SaaS
   dashboard. WazPresence is the visual centerpiece, surrounded by
   capability panels. The page must fit a normal desktop viewport
   without scrolling; small-screen scrolling is acceptable.
10. **Required-integration health is first-class.** If a required
    integration (Google, the LLM, identity config) is missing or
    broken on app load, render an explicit, named error state at
    the top of the home page. Do not let panels silently degrade
    into "not connected" pills as if that were normal.
11. **Wasif-first copy.** UI strings refer to the user as Wasif
    (or by configured display name) — never "the user", never
    a generic SaaS pronoun.

## Allowed responsibilities

- Pages, components, layout, client-side state.
- Calling `apps/backend/` over typed contracts.
- Rendering approval prompts, alert lists, briefings, inspection /
  revocation surfaces.
- Local-only UX state (open panels, theme, last-viewed filter).

## Out of scope here

- Persistence beyond local UI state.
- Authorization decisions (the backend / runtime decide; the UI
  reflects).
- Audit-log production (server-side).
- Integration code (lives in [`../../integrations/`](../../integrations/)).

## Common mistakes to avoid

- Embedding a "demo" data array of fake emails / calendar events that
  looks real enough to be confused for live data.
- Caching an approval token in `localStorage` so the user "doesn't
  have to re-approve". This is forbidden — see
  [`../../docs/risk-model/approval-gates.md`](../../docs/risk-model/approval-gates.md) §7.
- Logging a request body that may contain personal data into the
  browser console.
- Reaching for a new dependency before checking if the existing
  stack solves the problem.

## Validation expectations

- Type-check and lint pass on every change.
- Component / accessibility tests for any new component.
- The change has been loaded in a real browser and the affected
  surface exercised. Report what you actually clicked.
