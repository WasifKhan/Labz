# ADR-0016 — Profile-aware job ranking + multi-board fan-out

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** product-architect / backend-engineer

## Context

The foundation slice ([ADR-0005](./0005-job-boards-foundation.md))
plus the one-click apply UX ([ADR-0010](./0010-one-click-job-apply.md))
gave Waz a single cross-board-deduplicated feed of canonical jobs.
The feed was sorted purely by `updated_at` — title was a search
signal at best, comp / location / seniority were not modelled, and
fixture rows mixed freely with high-fit roles.

Wasif's actual target is narrow and high-stakes:

- Senior / staff / leadership AI roles (Agentic AI Manager, Staff
  ML, Principal AI, Engineering Manager AI, Head of AI, …).
- ≥ CAD 250K (or FX-equivalent) total comp.
- Remote anywhere (Canada / USA preferred) **or** GTA hybrid /
  on-site. Hybrid / on-site outside the GTA is a hard reject.
- Strong agentic AI / LLM platform / RAG / MCP / multi-agent
  signal in the description, regardless of title.
- Reject internships, junior, data-analyst-only, content-only
  prompt roles.

The previous feed produced too much noise on every read and could
not explain why a row was — or was not — a fit.

Two related limits also surfaced:

- Live mode only fans out to one slug per provider, so live runs
  always picked a single company at a time.
- The frontend `JobsModule` showed `title · company · location ·
  comp.display` and nothing else — no match summary, no tier, no
  reasoning.

## Decision

Adopt a **profile-aware ranking layer** wired into the existing
`/api/jobs/available` endpoint, plus **multi-board live-mode fan-out**.

### Backend

1. `apps/backend/src/services/jobs/profile.ts` — single source of
   truth for Wasif's ranking-relevant profile (titles, seniority,
   domain keywords, leadership signals, comp threshold, GTA cities,
   North-America tokens, resume skills, currency→CAD table). Replaces
   any scattered hard-coded strings.

2. `apps/backend/src/services/jobs/salary.ts` — normalises
   `JobCompensation` into a CAD/year upper bound and a discrete
   `CompensationFit`:

   | Fit | Meaning |
   |---|---|
   | `confirmed_above_target` | upper bound ≥ 1.1× target |
   | `likely_above_target` | upper bound within ±10% of target |
   | `unknown_salary` | no comp listed |
   | `unknown_salary_but_plausible` | promoted by ranking when role is senior |
   | `below_target` | upper bound 50%-85% of target |
   | `clearly_too_low` | upper bound < 50% of target — hard reject |

3. `apps/backend/src/services/jobs/location.ts` — classifies the
   free-text location into `remote_preferred`, `remote_acceptable`,
   `gta_hybrid_or_onsite`, `location_unclear`, or
   `non_gta_onsite_reject`. Hybrid Toronto passes; Hybrid NYC does
   not.

4. `apps/backend/src/services/jobs/ranking.ts` — computes a
   `JobMatchScore` per canonical job: numeric score (0..100), tier
   (`bullseye | strong | good | weak | reject`), tag chips, positive
   reasons, concerns, plus the salary + location verdicts. The
   `JobsService.listAvailableJobs` step:
   - Scores every survivor of the existing applied / dismissed /
     standing-rule filters.
   - Drops `tier === "reject"` rows and counts them in
     `rankRejectedCount`.
   - Sorts descending by score.

5. **Multi-board live mode**. `ProviderConfig` gains an optional
   `liveBoardSlugs: string[]`. `config.ts` exposes
   `JOB_BOARDS_GREENHOUSE_BOARDS` / `_LEVER_COMPANIES` /
   `_ASHBY_ORGS` (comma-separated). Each provider fans out across
   every configured slug in parallel under the existing per-request
   timeout, stamping non-primary listings as `<slug>::<id>` so the
   per-job detail fetch can route back to the right board. Helper
   `apps/backend/src/providers/jobs/multi-board.ts` owns the
   parallel-fetch + fair-split logic.

### Contracts

`packages/contracts` adds `CompensationFit`, `LocationFit`,
`JobMatchTier`, `JobCompensationVerdict`, `JobLocationVerdict`,
`JobMatchScore`, `ScoredCanonicalJob`. `AvailableJobsResponse.jobs`
becomes `ScoredCanonicalJob[]` and gains `rankRejectedCount`.

### Frontend

- `JobsModule` rail card renders the tier chip, up to three match
  tags, and the one-sentence match summary.
- `JobRenderer` focus view renders a new `MatchAnalysis` panel:
  tier chip + score, summary, comp + location reasoning grid,
  match tags, positive reasons, concerns.
- CSS additions are colour-tier-only — no layout change.

## Consequences

- `/api/jobs/available` returns **scored, sorted, filtered** rows
  instead of `updated_at`-ordered raw canonical rows. Junior /
  non-GTA-onsite / clearly-too-low-comp rows now disappear from
  the feed.
- The rail and focus surfaces now explain *why* each row matched.
  Operators can compare two roles by tier + tags + concerns at a
  glance.
- Live mode can cover many AI-focused companies per refresh by
  filling `JOB_BOARDS_*_BOARDS` / `_COMPANIES` / `_ORGS`. Each slug
  is a single GET; no auth, no POST.
- Fixture data is mixed in fit — several fixture rows (Hybrid
  London, Hybrid Boston, Senior Product Designer) are now
  classified as `reject` and disappear from the active feed. Tests
  rely on the surviving fixtures (Staff Software Engineer remote
  US, ML Engineer Toronto, …) which still pass the ranker.
- No change to §12 — submission stays code-level deferred.
- No change to ADR-0007 (single user remains Wasif).

Docs updated alongside this ADR:

- [`docs/integrations/job-boards.md`](../integrations/job-boards.md)
  gains a "Ranking & profile signals" section + the new env
  variables and the `ScoredCanonicalJob` contract.
- [`docs/context/open-questions.md`](../context/open-questions.md)
  closes "search criteria + ranking signals were unmodelled" as
  resolved by this ADR.

## Alternatives considered

- **LLM-driven ranking.** Considered prompting an LLM with the
  canonical job + Wasif's resume to score each row. Rejected for
  this ADR because (a) the existing `LlmProvider` consumers are
  explicitly listed in `apps/backend/CLAUDE.md` and adding a third
  needs its own ADR, (b) cost + latency on every refresh, and (c)
  the heuristic ranker covers the named criteria transparently and
  is testable. ADR-0037 later accepted a bounded LLM re-ranker on
  top of these hard gates.
- **Title-only filter.** Rejected — Wasif explicitly asked that
  title not be a hard filter, since strong AI/ML engineering
  management roles often hide under titles like "Engineering
  Manager" with no AI/ML qualifier.
- **Per-user preference store as the source of truth.** Considered
  pulling profile signals from `preferences` keys instead of a
  const file. Deferred — the const file is enough for v1 and a
  preference-backed override layer can be added later without a
  contract change.
- **Drop hard-rejected rows silently.** Rejected — every drop is
  counted in `rankRejectedCount` so the history view can surface
  "N hidden — poor fit" honestly.

## Open follow-ups

- LLM re-ranker on top of the heuristic score — accepted in ADR-0037.
- Preference-backed overrides for the profile tables so Wasif can
  tune comp threshold or add bullseye titles without a redeploy.
- Per-employer "save for later" surface — the current dismiss flow
  is binary; some borderline rows deserve a "remind me later".
- Live coverage of company career pages that don't expose any of
  the three ATSes (separate spec).
