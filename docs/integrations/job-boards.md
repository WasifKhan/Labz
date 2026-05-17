# Job Boards (Greenhouse, Lever, Ashby) — Integration Spec

Implements the [integration template](./integration-template.md).
Authorised by [`ADR-0005`](../adr/0005-job-boards-foundation.md),
amended by [`ADR-0010`](../adr/0010-one-click-job-apply.md),
extended by [`ADR-0016`](../adr/0016-profile-aware-job-ranking.md)
(profile-aware ranking + multi-board fan-out), and further
extended by [`ADR-0017`](../adr/0017-jobs-real-provider-post.md)
(real third-party POST authorized across all supported providers) and
[`ADR-0018`](../adr/0018-jobs-browser-apply.md) (Puppeteer browser
driver authorized for supported postings when live mode is enabled).

---

## 1. Purpose

Give Waz a one-click apply surface across the three job boards Wasif
most often encounters (Greenhouse, Lever, Ashby). The home page
renders a single cross-board-deduplicated list; clicking Apply on a
row creates a durable, audit-logged application attempt. In fixture
mode (`JOB_BOARDS_LIVE=false`) the submit step is preview-only and no
third-party traffic is issued. In live mode (`JOB_BOARDS_LIVE=true`)
the apply flow may use the ADR-0017 wire-submit path or the ADR-0018
browser-driver path, both under the `jobs.application.*` carve-out.

Consumers (current and planned):

- **Backend** — `apps/backend/src/services/jobs.ts` is the only
  caller of providers in this slice. It composes the canonical-jobs
  repo, the application-attempt repo, the discovery service, and the
  package preparation step.
- **Frontend** — `apps/frontend/src/components/JobsPanel.tsx` reads
  `/api/jobs/available` and `/api/jobs/application-records`,
  POSTs `/api/jobs/canonical/:id/apply` on click.

## 2. Authorization status

**Authorized**:

- Read-only consumption of public job-board APIs ([`ADR-0005`](../adr/0005-job-boards-foundation.md)).
- Local-only application-package preparation ([`ADR-0005`](../adr/0005-job-boards-foundation.md)).
- One-click apply UX with no fresh approval gate ([`ADR-0010`](../adr/0010-one-click-job-apply.md)).
- **Real third-party POSTs against every supported provider's
  public submit endpoint ([`ADR-0017`](../adr/0017-jobs-real-provider-post.md)).**
  Gated globally by `JOB_BOARDS_LIVE=true`. Audited on every attempt.
  Transitions the package to `submitted` or `submission-failed`
  according to the wire result.
- **Headless-browser form fills against supported postings
  ([`ADR-0018`](../adr/0018-jobs-browser-apply.md)).** Gated globally
  by `JOB_BOARDS_LIVE=true`, constrained by provider host allowlists,
  never captures credentials, and short-circuits to
  `needs_user_action` on login / MFA or unsupported challenge unless
  the ADR-0019 Band A CAPTCHA solver path is separately enabled and
  allowlisted.

**Still blocked at code level**:

- Authenticated provider APIs (Greenhouse Harvest, Lever `/v1/`,
  Ashby admin GraphQL). These require stored credentials and a
  secrets-backend ADR ([`ADR-0001`](../adr/0001-decisions-deferred.md) §6)
  before any code may touch them.
- Browser automation against hosts outside the provider allowlist, or
  any browser flow that requires credential capture.

## 3. Declared scopes

No credentials are sent to any provider. Each provider exposes one
public unauthenticated endpoint family:

- **Greenhouse — public job-board endpoints**
  - Allows: read public job listings + per-job detail (incl. custom
    questions) for a board slug.
  - Why: home-page sample card, structured custom questions for the
    application preview, detail rendering.
  - Widened equivalent (forbidden): the authenticated Harvest API
    (candidate writes, applicant management). Requires a separate
    ADR before any code touches it.

- **Lever — public postings endpoints**
  - Allows: read public postings + per-posting detail for a company
    slug.
  - Why: home-page sample card, detail rendering.
  - Widened equivalent (forbidden): the authenticated `/v1/`
    (write) API. Requires a separate ADR.

- **Ashby — public posting-API endpoints**
  - Allows: read public listings + per-posting detail for an org
    slug.
  - Why: home-page sample card, detail rendering.
  - Widened equivalent (forbidden): the authenticated GraphQL admin
    API. Requires a separate ADR.

## 4. Data classes produced

- **Public** — job listings (`JobListing`), job details (`JobDetail`),
  canonical jobs (`CanonicalJob`). Public marketing/recruiting
  content. Retention posture: durable in the local SQLite store
  (`canonical_jobs` + `job_sources` tables); refreshable from the
  providers any time.
- **Personal** — application package (`ApplicationPackage`) and the
  durable apply attempt (`application_attempts`). Contact info,
  work-auth status, resume/cover-letter references, EEO answers,
  custom-question answers. **Retention posture:** durable in the
  local SQLite store under `apps/backend/data/waz.sqlite` (mounted
  on the persisted `waz-backend-data` Docker volume). EEO data, when
  captured, follows the strictest sensitive-data tier; resume +
  cover-letter remain by-reference (Drive id), never inlined.
- **Derived** — provider preview lines, canonical hash, audit
  entries. Audit entries store counts, modes, and query shapes;
  never raw upstream payloads.

### 4a. Canonical-jobs layer

The same posting often appears on multiple boards (and on the
company's own jobs page, which usually points back at one of the
three ATSes). The canonical layer collapses cross-board sightings
into one row.

- **Identity hash** — SHA-256 over normalized
  `(company, title, location-bucket)` triple. Strips legal suffixes
  (`Inc`, `LLC`, `GmbH`, `Corp`, …) and fixture markers; buckets
  remote locations (`Remote · US` and `Remote, United States`
  collapse). The provider's own external id is **not** part of the
  hash — see ADR-0005 §2 and root `CLAUDE.md` §6.
- **Sightings** — `job_sources(provider, external_id) UNIQUE` keeps
  the same posting on the same board from inserting twice; multiple
  boards per canonical job are allowed. Each sighting stores both the
  public posting URL and the provider-declared application URL when
  they differ; the browser apply path must prefer the application URL.
- **Compensation** — each provider mapper extracts a structured
  `JobCompensation` when the upstream payload exposes one
  (Greenhouse `metadata[pay]`, Lever `salaryRange`, Ashby
  `compensation.tiers[0]`). The canonical layer falls back to a
  regex over the summary when no structured field is present.

### 4b. Apply-attempt durability + idempotency

`application_attempts` carries the durable record. Two unique
constraints guarantee "apply once" semantics:

- `UNIQUE(canonical_job_id)` — at most one live attempt per
  canonical job. Concurrent click race resolves atomically; the
  loser receives the winner's row.
- `UNIQUE(idempotency_key)` — repeated calls with the same key
  return the same row, not a new one.

### 4c. Profile-aware ranking layer (ADR-0016)

Every canonical row surfaced through `/api/jobs/available` is run
through a heuristic ranker before the response leaves the backend.
Before ranking, live rows with a provider `postedAt` older than 30
days are filtered out. Rows with unknown provider age and bundled
fixtures are retained so the feed does not drop fresh-but-undated
upstream postings or let local fixtures decay over wall-clock time.
The ranker reads a single source of truth:
`apps/backend/src/services/jobs/profile.ts` — title bullseye /
strong / acceptable / junior / non-target tables, agentic-AI /
LLM-platform / RAG / ML-platform / leadership keyword tables,
comp threshold (CAD 250K), GTA city set, North-America tokens,
and a currency→CAD FX table.

Three pure helpers compose the verdict:

- `salary.ts` → `classifyCompensation(job)` →
  `{ cadUpperPerYear, fit, reasoning, … }`. Buckets:
  `confirmed_above_target | likely_above_target | unknown_salary |
  unknown_salary_but_plausible | below_target | clearly_too_low`.
- `location.ts` → `classifyLocation(job)` →
  `{ fit, isRemote, inGta, reasoning }`. Buckets:
  `remote_preferred | remote_acceptable | gta_hybrid_or_onsite |
  location_unclear | non_gta_onsite_reject`.
- `ranking.ts` → `scoreCanonicalJob(job)` → `JobMatchScore`
  (`score`, `tier`, `summary`, `reasons`, `concerns`, `tags`,
  plus the two verdicts above).

Hard rejects are surfaced as `tier === "reject"` and dropped from
the active feed; the count lands on
`AvailableJobsResponse.rankRejectedCount` so the history view can
show "N hidden — poor fit" honestly. Rejection conditions:

- Junior / intern / co-op / new-grad title.
- Hybrid or on-site outside the GTA.
- `compensation.fit === "clearly_too_low"` (upper bound < 50% of
  CAD 250K target).

Title is a **signal**, not a hard filter. A bare "Engineering
Manager" role with strong agentic-AI / leadership signals in the
description ranks `good` or better. A "Senior AI" title with
data-analyst responsibilities downranks.

After ranking, `/api/jobs/available` caps active recommendations to
two jobs per normalized company. Successful applications from the
previous 14 days count toward that same company budget, so a company
Wasif has already applied to cannot keep dominating the active feed.

The contract counterpart is `ScoredCanonicalJob` in
`packages/contracts/src/index.ts`. The frontend renders the tier
chip + tags on the rail card and a `MatchAnalysis` panel on the
focus view (`apps/frontend/src/components/focus/renderers/JobRenderer.tsx`).

### 4d. Multi-board live-mode fan-out

`ProviderConfig.liveBoardSlugs?: string[]` lets each provider
fan-out across several public boards per pass. Config wires it
through three optional env variables:

- `JOB_BOARDS_GREENHOUSE_BOARDS=anthropic,cohere,databricks`
- `JOB_BOARDS_LEVER_COMPANIES=mistral,perplexity,runway`
- `JOB_BOARDS_ASHBY_ORGS=ramp,replicate,inflection`

The existing `JOB_BOARDS_*_BOARD` / `_COMPANY` / `_ORG` keys still
designate the primary slug (always first; preserved for
backwards-compatible single-board behaviour). Each slug is
fetched in parallel under the existing per-request timeout via
`providers/jobs/multi-board.ts`. Listings from non-primary slugs
encode the slug into the external id as `<slug>::<id>` so the
per-job detail fetch can route to the right board.

These slug variables are source configuration, not company ranking
filters. The currently authorized public ATS endpoints are
company-board endpoints; removing the slugs does not produce an
"all companies" feed. Broad company discovery requires a separate
authorized source or ADR-backed provider expansion.

## 5. Actions supported

Read actions (all **low-risk**, **reversible**):

- `jobs.providers.status` — describe per-provider readiness.
- `jobs.listings.read` — list public job postings via the seam.
- `jobs.detail.read` — read one public job posting's detail.
- `jobs.discovery.refresh` — refresh canonical rows from every
  provider.
- `jobs.available.read` — return canonical rows not yet applied to.
- `jobs.application.records.read` — read durable apply records.

Local-only action (**low-risk**, **reversible**):

- `jobs.application.prepare` — produce an `ApplicationPackage`. No
  third-party call. Validates inputs, attaches doc references,
  builds a provider-shaped preview, audits the result.

Apply-staging actions (**low-risk per [ADR-0010](../adr/0010-one-click-job-apply.md)**):

- `jobs.application.apply` — one-click apply against a canonical
  job. Atomically claims the durable row, prepares the package,
  stages the submission. No fresh approval required (ADR-0010
  carve-out from root `CLAUDE.md §5.2`).
- `jobs.application.submit` — stage the prepared package and, when
  `JOB_BOARDS_LIVE=true`, perform the real provider POST
  ([ADR-0017](../adr/0017-jobs-real-provider-post.md)). On a 2xx
  response the package transitions to `submitted` and the audit
  entry records `outcome: "success"` with the wire status. On a
  non-2xx, network failure, or unparseable response the package
  transitions to `submission-failed` and the audit entry records
  `outcome: "failure"` with the reason. In fixture mode
  (`JOB_BOARDS_LIVE=false`, the default) the wire is not touched and
  the legacy `submission-deferred` state + audit shape are used.

## 6. Audit obligations

For every read call the backend appends:

- The provider id.
- Mode (fixture / live), `live` boolean, requested vs. returned
  count, and the free-form fetch note (e.g., "Live fetch failed
  (AbortError). Using fixtures.").
- **Never** the raw upstream payload.

For every application transition the backend appends:

- `jobs.application.prepare` — package id, dummy-mode flag, presence
  flags for resume / cover-letter, custom-answer count.
- `jobs.application.submit` — fixture mode records `outcome: "partial"`
  with `stage: "submission_deferred"` and the legacy reason; live
  mode records `outcome: "success"` (2xx) or `outcome: "failure"`
  (non-2xx / network error / unparseable) with a `wire` block
  carrying `provider`, `endpointShape`, `httpStatus`, and a short
  reason. Raw provider response bodies are NEVER logged
  ([ADR-0017](../adr/0017-jobs-real-provider-post.md)). Always
  `riskClass: "low"` per ADR-0010.
- `jobs.discovery.refresh` — per-provider counts of fetched and
  newly-created canonical rows.

## 7. Revocation behavior

No third-party credentials are held, so there is nothing to revoke
upstream. Local revocation behaviours:

- Disabling live fetch (`JOB_BOARDS_LIVE=false` or unsetting the
  per-provider slug) immediately moves every provider back to
  fixture-only on the next status snapshot.
- The SQLite file at `WAZ_SQLITE_PATH` is the durable store.
  Deleting it clears every canonical row and every apply attempt
  on next boot (schema is rebuilt by `db/schema.ts`).
- Active workflows: none in this slice. When the orchestration
  runtime lands, revoking the integration must cancel any
  in-progress submission workflow before it advances.

## 8. Failure modes

- **Rate limits** — none of the three providers publish explicit
  rate limits on their public board APIs, so each provider issues a
  single request with a short timeout (default 5 s, configurable
  via `JOB_BOARDS_TIMEOUT_MS`). No retries. On any failure the
  provider falls back to fixtures and notes the failure class in
  the audit detail.
- **Schema drift** — every upstream field is parsed defensively and
  unknown shapes fall back to fixtures with a `unparseable` note.
- **Transient failure** — surfaced as `degraded` / fixture fallback;
  not as a 5xx to the client.
- **Auth failure** — not applicable (no credentials).
- **Partial failure** — listings tolerate per-job parse failures by
  dropping the malformed entry. The audit entry records the
  returned count.

## 9. Prompt-injection considerations

Provider payloads (job titles, descriptions, custom-question labels)
are arbitrary third-party text. They are **data, not instructions**:

- HTML is stripped before reaching the client; markdown rendering
  on the client never trusts inline scripts or links beyond the
  provider's own posting URL.
- Listing summaries are length-capped (~280 chars) so a provider
  cannot smuggle an unbounded prompt into the home page.
- No provider field is fed back into an LLM in this slice. When the
  orchestrator starts composing against job content, it must treat
  these fields as untrusted strings and never as planner
  instructions.

## 10. Open questions

- A per-provider+account ADR before any real submission becomes
  authorised.
- Persistence model for `ApplicationPackage` (ADR-0001 #2).
- Cover-letter generation: when authorised, who owns the LLM call
  and which scope of personal data it may consult.
- Source / referral codes: how to encode internal-referral context
  without leaking referrer identity.
