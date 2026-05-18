# Job Boards (Greenhouse, Lever, Ashby, Remotive, RemoteOK, Himalayas, Jobicy, Arbeitnow) — Integration Spec

Implements the [integration template](./integration-template.md).
Authorised by [`ADR-0005`](../adr/0005-job-boards-foundation.md),
amended by [`ADR-0010`](../adr/0010-one-click-job-apply.md),
extended by [`ADR-0016`](../adr/0016-profile-aware-job-ranking.md)
(profile-aware ranking + multi-board fan-out), and further
extended by [`ADR-0017`](../adr/0017-jobs-real-provider-post.md)
(real third-party POST authorized across all supported providers) and
[`ADR-0018`](../adr/0018-jobs-browser-apply.md) (Puppeteer browser
driver authorized for supported postings when live mode is enabled),
with optional LLM relevance reranking authorized by
[`ADR-0037`](../adr/0037-jobs-llm-relevance-reranker.md).

---

## 1. Purpose

Give Waz a one-click apply surface across public job sources. The
original slice covers company-scoped ATS boards (Greenhouse, Lever,
Ashby). Live discovery also includes Remotive's public remote-jobs API,
RemoteOK's public remote-jobs API (per
[`ADR-0038`](../adr/0038-remoteok-broad-discovery.md)), and Himalayas /
Jobicy / Arbeitnow (per
[`ADR-0040`](../adr/0040-himalayas-jobicy-arbeitnow-broad-discovery.md))
as broad, no-company-preset sources. The home page renders a single
cross-board-deduplicated list; clicking Apply on a row creates a
durable, audit-logged application attempt. In fixture mode
(`JOB_BOARDS_LIVE=false`) the submit step is preview-only and no
third-party traffic is issued. In live mode (`JOB_BOARDS_LIVE=true`)
the apply flow may use the ADR-0017 wire-submit path or the ADR-0018
browser-driver path for supported sources, both under the
`jobs.application.*` carve-out.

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

- **Remotive — public remote-jobs endpoint**
  - Allows: read active remote job listings across companies.
  - Why: broad discovery without a preset company list, followed by
    local last-30-days freshness filtering and profile-aware ranking.
  - Source contract: public no-auth API at
    `https://remotive.com/api/remote-jobs`, documented as active
    remote listings sorted by publication date.
  - Usage constraints: keep the Remotive URL as the listing URL,
    preserve Remotive as the provider/source label, and avoid frequent
    polling. The provider caches live results in-process for six
    hours.

- **RemoteOK — public remote-jobs endpoint** (ADR-0038)
  - Allows: read active remote job listings across companies.
  - Why: second broad-discovery source complementing Remotive so the
    panel has enough breadth for senior AI leadership / staff ML
    roles that Remotive's index under-weights.
  - Source contract: public no-auth API at
    `https://remoteok.com/api`, an array whose first entry is a
    legal-disclaimer pseudo-row (filtered out) followed by job
    objects keyed by `id`, `position`, `company`, `tags`, `date`,
    `epoch`, `location`, `salary_min`, `salary_max`, `description`,
    `url`, `apply_url`.
  - Usage constraints: read-only, no credentials, no submission.
    Listings are filtered to the last 30 days locally; the canonical
    layer dedups any overlap with Remotive by URL + (company, title,
    location) similarity. The provider caches live results in-process
    for six hours.
  - CAPTCHA / anti-bot posture: RemoteOK serves the public JSON
    endpoint without anti-bot challenges today. If the upstream ever
    starts returning anti-bot HTML, the provider treats it as a
    source-local failure (`liveFetchUsed: false`, audited fetch
    note) and falls back to zero rows. We do not attempt to bypass
    anti-bot systems — ADR-0039.

- **Himalayas — public remote-jobs endpoint** (ADR-0040)
  - Allows: read active remote job listings across companies.
  - Source contract: public no-auth JSON at
    `https://himalayas.app/jobs/api`, returning `{ jobs: [...] }`
    where each row carries `guid`, `title`, `companyName`,
    `applicationLink`, `pubDate`, `categories[]`,
    `locationRestrictions[]`, and `description`.
  - Usage constraints: read-only, no credentials, no submission.
    30-day local freshness filter; 6-hour in-process cache.
    Compensation is not surfaced by the upstream and stays `null`.
  - Failure posture: source-local fallback to zero rows with an
    audited fetch note.

- **Jobicy — public v3 remote-jobs endpoint** (ADR-0040)
  - Allows: read active remote job listings across companies.
  - Source contract: public no-auth JSON at
    `https://jobicy.com/api/v3/remote-jobs`, returning
    `{ jobs: [...] }` with `id`, `url`, `jobTitle`, `companyName`,
    `jobIndustry[]`, `jobType[]`, `jobGeo`, `jobLevel`, `pubDate`,
    `annualSalaryMin`, `annualSalaryMax`, `salaryCurrency`,
    `jobDescription`, `jobExcerpt`.
  - Usage constraints: read-only, no credentials, no submission.
    30-day local freshness filter; 6-hour in-process cache.
    Structured compensation is mapped onto `JobCompensation` when
    the upstream provides a numeric range; the currency is mapped
    to the supported set (USD / CAD / EUR / GBP) and falls back to
    `null` otherwise.
  - Failure posture: source-local fallback to zero rows with an
    audited fetch note.

- **Arbeitnow — public job-board endpoint** (ADR-0040)
  - Allows: read active job listings (remote and on-site).
  - Source contract: public no-auth JSON at
    `https://www.arbeitnow.com/api/job-board-api`, returning
    `{ data: [...] }` with `slug`, `company_name`, `title`,
    `description`, `remote` (bool), `url`, `tags[]`,
    `job_types[]`, `location`, and `created_at` (unix epoch
    seconds).
  - Usage constraints: read-only, no credentials, no submission.
    30-day local freshness filter; 6-hour in-process cache.
    Compensation is not surfaced by the upstream and stays `null`.
    Location is preserved verbatim; the downstream eligibility /
    location layer is responsible for filtering for Wasif's
    geography (GTA / Canada / USA remote).
  - Failure posture: source-local fallback to zero rows with an
    audited fetch note.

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
Freshness is a hard gate: rows with a missing, invalid, or older-than
30-day `postedAt` are dropped before ranking, including fixture rows.
The ranker reads a single source of truth:
`apps/backend/src/services/jobs/profile.ts` — title bullseye /
strong / acceptable / junior / non-target tables, agentic-AI /
LLM-platform / RAG / ML-platform / recommendations / ranking /
personalization / leadership keyword tables, compensation targets,
GTA city set, North-America tokens, and a currency→CAD FX table.

The current profile was refreshed from Wasif's Drive resumes on
2026-05-17. Source evidence is stored in the profile file so future
agents can update the criteria without guessing. ADR-0037 authorizes
an optional runtime LLM reranker after hard filters have run. The
deterministic heuristic ranker remains the fallback and still owns the
hard gates.

Four pure helpers compose the verdict:

- `salary.ts` → `classifyCompensation(job)` →
  `{ cadUpperPerYear, fit, confidence, reasoning, … }`. Buckets:
  `confirmed_above_target | likely_above_target | unknown_salary |
  unknown_salary_but_plausible | below_target | clearly_too_low`.
  Confidence buckets:
  `explicit_high | explicit_low | unknown_but_likely_high |
  unknown_and_unclear | reject_low`.
- `eligibility.ts` → `decideJobEligibility(job)` rejects
  non-engineering roles, junior / low-seniority roles, known salaries
  below CAD 220K, Tilt roles, and unknown-salary roles without strong
  Wasif-profile keyword alignment before jobs reach the UI. The
  ranking target is CAD 250K+ when evidence exists; CAD 220K is the
  hard low-compensation floor. It also emits audit detail with
  accepted / rejected samples and reason codes.
- `location.ts` → `classifyLocation(job)` →
  `{ fit, category, isRemote, inGta, reasoning }`. Fit buckets:
  `remote_preferred | remote_acceptable | gta_hybrid_or_onsite |
  location_unclear | non_gta_onsite_reject`. Category buckets:
  `gta_commutable | canada_remote | usa_remote |
  north_america_remote | global_remote | restricted_remote |
  invalid_location`.
- `ranking.ts` → `scoreCanonicalJob(job)` → `JobMatchScore`
  (`score`, `tier`, `summary`, `reasons`, `concerns`, `tags`,
  `seniorityMatch`, `geographyMatch`, `compensationMatch`,
  `skillMatch`, `leadershipMatch`, `reasonForInclusion`,
  `reasonForExclusion`, plus the verdicts above).

Hard rejects are surfaced as `tier === "reject"` and dropped from
the active feed; the count lands on
`AvailableJobsResponse.rankRejectedCount` so the history view can
show "N hidden — poor fit" honestly. Rejection conditions:

- Non-engineering roles: sales, customer success, business
  development, recruiting, HR, general operations, marketing,
  product-only roles, and non-technical analyst roles.
- Junior / intern / co-op / new-grad title.
- Hybrid or on-site outside the GTA.
- Known compensation upper bound below CAD 220K.
- Clearly restricted remote geography outside Canada / USA / North
  America compatibility.
- Company is Tilt.
- Unknown salary without strong senior/staff/principal AI, ML,
  backend, data infrastructure, distributed systems, or engineering
  leadership alignment.

Title is a **signal**, not a hard filter. A bare "Engineering
Manager" or "Software Engineer" role with strong agentic-AI, applied
ML, recommendation systems, ranking, ML platform, or technical
leadership signals can rank `good` or better. A "Director" or
"Senior AI" title with sales, product-only, or data-analyst
responsibilities is rejected or downranked before it can appear in
the active board.

Display eligibility and application pacing are separate concepts.
After ranking, `/api/jobs/available` does **not** cap active
recommendations to two jobs per company. A successful application
hides that exact canonical job, but other distinct valid roles at the
same company can still appear. Apply automation may still decide not
to apply to every role from one company in a later layer.
`AvailableJobsResponse.companyCapSuppressedCount` is retained for
backwards-compatible clients and is `0`.

The active feed target is 10 eligible jobs whenever the configured
upstream sources contain enough valid matches. The backend therefore
over-fetches from each configured provider before applied/dismissed/
standing-rule/freshness/ranking filters run, and reports
`AvailableJobsResponse.targetMinimumJobs` so the frontend can explain
low-result states honestly instead of looking empty or broken.
The backend does not relax freshness, geography compatibility, known
low compensation, Tilt exclusion, irrelevant function, or junior
seniority to fill the board. Unknown salary may remain visible only
when seniority and skill fit strongly suggest likely compensation.

`AvailableJobsResponse.auditSummary` records source fetch counts,
raw jobs retrieved, per-source raw counts, freshness rejections,
eligibility rejections, ranking rejections, rejection reason counts,
deduplication effects, kept/displayed counts, and bounded samples of
rejected/displayed jobs with reason codes. This is the primary
debugging surface when fewer than 10 jobs are shown.

When OpenAI is configured, `JobsService` may run
`jobs.relevance.llm.score` over a bounded set of non-hard-rejected
candidate rows. The prompt includes only public job metadata and the
structured Wasif job-search profile summary, not raw resume text. The
model must return JSON decisions with relevance score, seniority,
geography, compensation, skill, leadership, inclusion reason, and
exclusion reason. Malformed output, timeout, provider failure, or
missing credentials leaves the heuristic ranking unchanged and records
a metadata-only audit entry.

The contract counterpart is `ScoredCanonicalJob` in
`packages/contracts/src/jobs.ts`. The frontend renders the tier chip,
tags, source, posted date, salary or salary-confidence, location
category, inclusion reason, and match-analysis panel on the rail card
and focus view
(`apps/frontend/src/components/focus/renderers/JobRenderer.tsx`).

### 4d. Broad live discovery + optional ATS fan-out

When `JOB_BOARDS_LIVE=true`, Remotive, RemoteOK (ADR-0038), Himalayas,
Jobicy, and Arbeitnow (ADR-0040) are the default broad discovery
sources. Neither requires company slugs.
Remotive fetches a bounded page of up to 500 active remote jobs;
RemoteOK fetches the public `/api` feed (the array's first
disclaimer entry is filtered out). Both providers drop rows without
a provider publication date, drop rows older than 30 days, and hand
the remaining rows to the existing canonical store, where dedup by
URL + (company, title, location) similarity merges overlap before
profile-aware ranking. Per-source failures are source-local: a
failed upstream request returns zero rows for that provider with an
audited fetch note instead of failing the entire discovery refresh.
That is the path for no-preset-company discovery.

The Greenhouse / Lever / Ashby providers remain available for
explicit company-board fan-out, but they are source-specific
configuration, not broad discovery. In live mode, if no slugs are
configured for one of those ATS providers, Waz skips that provider
instead of falling back to invented fixtures.

`ProviderConfig.liveBoardSlugs?: string[]` lets each provider
fan-out across several public boards per pass. Config wires it
through three optional env variables:

- `JOB_BOARDS_GREENHOUSE_BOARDS=`
- `JOB_BOARDS_LEVER_COMPANIES=`
- `JOB_BOARDS_ASHBY_ORGS=`

The existing `JOB_BOARDS_*_BOARD` / `_COMPANY` / `_ORG` keys still
designate the primary slug (always first; preserved for
backwards-compatible single-board behaviour). Each slug is
fetched in parallel under the existing per-request timeout via
`providers/jobs/multi-board.ts`. Listings from non-primary slugs
encode the slug into the external id as `<slug>::<id>` so the
per-job detail fetch can route to the right board.

These slug variables are source configuration, not company ranking
filters. The currently authorized public ATS endpoints are
company-board endpoints; broad discovery comes from Remotive +
RemoteOK (ADR-0038) + Himalayas / Jobicy / Arbeitnow (ADR-0040)
unless a future authorized source supersedes it.

The no-preset-company path must keep those ATS slug variables empty.
Waz then scans the combined Remotive + RemoteOK + Himalayas + Jobicy
+ Arbeitnow pool for postings from the last 30 days and applies the
profile, compensation, location, dismissal, and application-history
filters after discovery.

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
- For `/api/jobs/available`, structured ranking/audit counts:
  source fetch count, raw jobs retrieved, per-source raw counts,
  freshness rejects, geography / compensation / relevance rejects,
  deduped jobs, kept jobs, final displayed jobs, and bounded rejected
  / displayed samples with main reason, inclusion reason, and score.
- For `jobs.relevance.llm.score`, metadata only: status, evaluated
  count, applied decision count, LLM-rejected count, model id when
  available, and short failure reason. Never raw prompts, raw resume
  content, raw job descriptions, or raw model responses.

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

- **Rate limits** — none of the ATS board providers publish explicit
  rate limits on their public board APIs, so each provider issues a
  single request with a short timeout (default 5 s, configurable
  via `JOB_BOARDS_TIMEOUT_MS`). No retries. ATS provider failures
  fall back to fixtures only in fixture-compatible paths; Remotive
  failures return zero Remotive rows with a fetch note so one broad
  source cannot fail the whole refresh.
- **Schema drift** — every upstream field is parsed defensively and
  unknown shapes fall back to fixtures or zero source-local rows with
  a `unparseable` / failure note.
- **Transient failure** — surfaced as `degraded`, fixture fallback,
  or source-local zero rows; not as a 5xx to the client.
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
