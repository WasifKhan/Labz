# ADR-0040 — Himalayas, Jobicy, and Arbeitnow as broad-discovery sources

- **Status:** Accepted
- **Date:** 2026-05-17
- **Owner:** Wasif

## Context

The home Jobs panel had only Remotive and RemoteOK
([ADR-0038](./0038-remoteok-broad-discovery.md)) as broad
no-company-preset sources. That left visible breadth thin for senior
AI-leadership / staff-ML roles — Remotive over-indexes on full-remote
generalist postings; RemoteOK over-indexes on engineering ICs. The
ATS providers (Greenhouse / Lever / Ashby) require slug lists and so
do not widen broad discovery without violating the "no preset company
pool" rule (memory: `feedback_jobs_no_preset_companies`).

Three additional public, no-auth, slug-less, multi-company sources
are widely used in this market: Himalayas, Jobicy, and Arbeitnow.
Each exposes a documented JSON feed and does not require credentials.

## Decision

Add three providers under `apps/backend/src/providers/jobs/`,
implementing the existing `JobProvider` interface against each
source's documented public JSON endpoint:

- `HimalayasProvider` (id `"himalayas"`, endpoint
  `https://himalayas.app/jobs/api`).
- `JobicyProvider` (id `"jobicy"`, endpoint
  `https://jobicy.com/api/v3/remote-jobs`).
- `ArbeitnowProvider` (id `"arbeitnow"`, endpoint
  `https://www.arbeitnow.com/api/job-board-api`).

Each provider:

- Is read-only. `submitApplication` returns
  `endpointShape: "<id>:external-apply"` with `ok: false` —
  the canonical job's URL is the real apply path.
- Filters listings to the last 30 days
  (`<ID>_MAX_AGE_DAYS = 30`).
- Caches its response in-process for 6 hours.
- Goes through the same canonical / dedup / eligibility / ranking
  pipeline every other provider goes through. Overlap is deduped at
  the canonical layer by URL + (company, title, location) similarity.
- Is enabled only in live mode (`JOB_BOARDS_LIVE=true`), the same
  gate that already governs Remotive + RemoteOK.
- Sends no credentials, accepts no credentials, and stores no
  source-specific state.
- Handles missing fields gracefully (compensation, location,
  industry/tags) and never invents data. Compensation is only
  surfaced when the upstream payload exposes a structured range
  (Jobicy's `annualSalaryMin` / `annualSalaryMax`); Himalayas and
  Arbeitnow do not surface structured compensation today, so the
  field stays `null`.
- Per-source failures are source-local: a failed upstream returns
  zero rows for that provider with an audited fetch note, and never
  fails the entire discovery refresh.

The `JobProviderId` contract in `packages/contracts/src/jobs.ts` is
extended with `"himalayas"`, `"jobicy"`, and `"arbeitnow"`. No other
contract changes.

The browser-apply host allowlist in
`apps/backend/src/services/jobs/browser-apply-port.ts` is extended
with each source's own listing host. As with RemoteOK, the listings
themselves usually point to an external employer ATS; the apply
flow short-circuits to `needs_user_action` whenever the canonical
URL is outside the per-provider allowlist for the resolved ATS host.

## Consequences

- The available-jobs response can show more breadth for senior AI
  leadership / staff-ML / director-level roles. The eligibility
  filter, ranking, freshness gate, and Tilt exclusion still apply
  unchanged.
- The "no preset company pool" memory
  (`feedback_jobs_no_preset_companies`) is updated: broad
  no-company discovery now sources from **Remotive, RemoteOK,
  Himalayas, Jobicy, and Arbeitnow**; ATS slugs remain blank unless
  explicitly authorized per provider.
- `docs/integrations/job-boards.md` lists the three new sources
  alongside Remotive and RemoteOK as broad-discovery sources.
- Audit emission and per-source diagnostics flow through the
  existing `JobDiscoveryService` — no new audit shape, no new
  permissions catalog entry.
- No new vendor relationship and no payment — every API used is
  the source's documented public endpoint.
- The `parseJobId` helper accepts the new provider ids; the
  application-runner builds an "open external link" plan for each
  (mirroring the existing Remotive / RemoteOK behaviour).

## Alternatives considered

- **Indeed / Glassdoor scraping**: rejected. Both have explicit
  anti-automation. Session policy excludes this path.
- **LinkedIn API**: rejected. No public listing surface; scraping
  violates terms.
- **YC Work-at-a-Startup**: requires auth; remains a candidate for
  a follow-up ADR.
- **One large aggregator (e.g. Adzuna)**: rejected for this slice.
  Three small public feeds keep per-source failure isolation
  trivial and add no credentialed surface.

## Open follow-ups

- If a board's upstream rate-limits or schema-drifts, the 6-hour
  cache may need tuning per source.
- Compensation extraction for Himalayas and Arbeitnow once they
  expose structured pay fields.
