# ADR-0038 — RemoteOK as a secondary broad-discovery source

- **Status:** Accepted
- **Date:** 2026-05-17
- **Owner:** Wasif

## Context

The home-page Jobs panel was rendering very few jobs even though
external boards (Glassdoor, LinkedIn) show many AI-leadership and
staff-ML postings that match Wasif's criteria. The discovery pipeline
in `apps/backend/src/services/jobs/` already supports multiple
sources, but in live mode only Remotive was active for broad
no-company discovery (per the prior
[feedback_jobs_no_preset_companies](../../[memory]) posture). One
broad source is too narrow — Remotive over-indexes on full-remote
generalist roles and under-indexes on senior AI leadership.

The other providers (Greenhouse / Lever / Ashby) require a slug list
and so cannot widen discovery on their own without violating the
"no preset company pool" rule. We need a second public, no-auth,
slug-less, multi-company source.

## Decision

Add a `RemoteOkProvider` (id `"remoteok"`) under
`apps/backend/src/providers/jobs/`, implementing the existing
`JobProvider` interface against RemoteOK's public no-auth JSON
endpoint at `https://remoteok.com/api`. The provider:

- Is read-only. `submitApplication` returns
  `endpointShape: "remoteok:external-apply"` with `ok: false` —
  RemoteOK is a discovery source only; the canonical job's URL is
  the real apply path.
- Filters listings to the last 30 days (`REMOTEOK_MAX_AGE_DAYS`).
- Caches its response for 6 hours.
- Goes through the same canonical / dedup / eligibility / ranking
  pipeline every other provider goes through. Overlap with Remotive
  is deduped at the canonical layer by URL + (company, title,
  location) similarity.
- Is enabled only in live mode (`JOB_BOARDS_LIVE=true`), the same
  gate that already governs Remotive.
- Sends no credentials, accepts no credentials, and stores no
  RemoteOK-specific state.

The `JobProviderId` contract in `packages/contracts/src/jobs.ts` is
extended with `"remoteok"`. No other contract changes.

## Consequences

- The available-jobs response can show more breadth. The eligibility
  filter, ranking, and 30-day freshness gate still apply.
- The "no preset company pool" memory
  ([feedback_jobs_no_preset_companies]) is updated: broad
  no-company discovery now sources from **Remotive *and* RemoteOK**;
  ATS slugs remain blank unless explicitly authorized per provider.
- `docs/integrations/job-boards.md` lists RemoteOK alongside Remotive
  as a broad-discovery source. The provider catalog in
  `apps/backend/src/services/jobs.ts` registers the new provider in
  live mode.
- Audit emission and per-source diagnostics flow through the
  existing `JobDiscoveryService` — no new audit shape, no new
  permissions catalog entry.
- No new vendor relationship and no payment — the API is public.

## Alternatives considered

- **YC Work-at-a-Startup, Levels.fyi search RSS, LinkedIn**: rejected
  for this ADR. LinkedIn has no public listing API and scraping
  would violate site terms. YC requires an auth flow. Levels.fyi
  does not expose a structured search feed. They remain candidates
  for a follow-up ADR if more breadth is needed.
- **Generic Indeed / Glassdoor scraping**: rejected. Both have
  explicit anti-automation. The session policy
  ("Do not bypass anti-bot systems, do not violate site terms")
  excludes this path.
- **Configuring more ATS slugs**: rejected for the broad-discovery
  layer. Pre-seeding a company list is a regression against
  [feedback_jobs_no_preset_companies]. Slug-driven discovery
  remains available per-provider when Wasif authorizes a specific
  company.

## Open follow-ups

- If volume is still sparse after this lands, consider a YC
  Work-at-a-Startup ADR (auth required) or a paid aggregator ADR.
- Re-evaluate the 6-hour cache window if upstream rate-limit signals
  appear.
