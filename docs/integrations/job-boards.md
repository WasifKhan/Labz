# Job Boards (Greenhouse, Lever, Ashby) — Integration Spec

Implements the [integration template](./integration-template.md).
Authorised by [`ADR-0005`](../adr/0005-job-boards-foundation.md) and
amended by [`ADR-0010`](../adr/0010-one-click-job-apply.md).

---

## 1. Purpose

Give Waz a one-click apply surface across the three job boards Wasif
most often encounters (Greenhouse, Lever, Ashby). The home page
renders a single cross-board-deduplicated list; clicking Apply on a
row stages a durable, audit-logged application package. The actual
third-party POST stays code-level §12-deferred until a future
per-provider+account ADR authorises a specific pairing.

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

**Still blocked at code level**:

- Real third-party POSTs against any provider's submit endpoint.
  Lifting this requires a per-provider+account ADR (`ADR-0011+`).
  Until then the apply flow records a `submission-deferred` audit
  entry and transitions the durable row to `applied`.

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
  boards per canonical job are allowed.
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
- `jobs.application.submit` — stage the prepared package. Records a
  `submission-deferred` audit entry with `outcome: "partial"` and
  `stage: "submission_deferred"`. Per root `CLAUDE.md §12` no real
  third-party POST is issued. Lifting this floor requires a per-
  provider+account ADR (`ADR-0011+`).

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
- `jobs.application.submit` — `outcome: "partial"` with
  `stage: "submission_deferred"` and the §12 reason. Always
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
