# Job Boards (Greenhouse, Lever, Ashby) — Integration Spec

Implements the [integration template](./integration-template.md).
Authorised by [`ADR-0005`](../adr/0005-job-boards-foundation.md).

---

## 1. Purpose

Give Waz a safe, fixture-first read surface for the three job boards
Wasif most often encounters (Greenhouse, Lever, Ashby) so the
foundation slice can:

- Render three real sample listings on the home page (one per
  provider).
- Exercise the orchestration / approval / audit seams against a
  realistic high-risk action class (`jobs.application.submit`)
  without actually applying to any job.
- Establish a provider-shaped seam that future routing, matching,
  and submission-when-authorised work can plug into without changing
  callers.

Consumers (current and planned):

- **Backend** — `apps/backend/src/services/jobs.ts` is the only
  caller of providers in this slice. The runtime's Orchestration
  agent will become the caller once the runtime gateway lands.

## 2. Authorization status

**Authorized** by [`ADR-0005`](../adr/0005-job-boards-foundation.md)
for **read-only** consumption of public job-board APIs and for
**local-only** application-package preparation. Submission remains
blocked by root `CLAUDE.md` §12; the submission stub never issues a
real third-party request in this slice.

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

- **Public** — job listings (`JobListing`), job details (`JobDetail`).
  These are public marketing/recruiting content. Retention posture:
  pass-through, no durable storage in this slice.
- **Personal** — application package (`ApplicationPackage`). Contact
  info, work-auth status, resume/cover-letter references, EEO
  answers, custom-question answers. Retention posture: in-memory
  only in this slice (NOT durable across restarts). When persistence
  is decided (ADR-0001 #2), EEO data must follow the strictest
  sensitive-data tier; custom-question answers must follow the
  per-source attribution rule. Minimisation: documents are stored
  by reference, never inlined; provider previews truncate long
  custom answers.
- **Derived** — provider preview lines and audit entries. Audit
  entries store counts, modes, and query shapes; never raw upstream
  payloads.

## 5. Actions supported

Read actions (all **low-risk**, **reversible**):

- `jobs.providers.status` — describe per-provider readiness.
- `jobs.listings.read` — list public job postings via the seam.
- `jobs.detail.read` — read one public job posting's detail.

Local-only action (**low-risk**, **reversible**):

- `jobs.application.prepare` — produce an `ApplicationPackage`. No
  third-party call. Validates inputs, attaches doc references,
  builds a provider-shaped preview, audits the result.

Write action — **NOT performed in this slice**:

- `jobs.application.submit` — **high-risk**, **irreversible**,
  `requiresFreshApproval: true`. Per root `CLAUDE.md` §12, even after
  the approval grants, the service records a `submission-deferred`
  audit entry and never issues a real third-party POST. Lifting this
  floor requires a per-provider+account ADR.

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
- `jobs.application.submit` (approval_required) — `denied` outcome
  with `stage: "approval_required"` and the approval id.
- `jobs.application.submit` (granted but deferred) — `partial`
  outcome with `stage: "submission_deferred"` and the §12 reason.
- `jobs.application.submit` (denied / expired) — matching outcome
  with the approval id.

## 7. Revocation behavior

No third-party credentials are held, so there is nothing to revoke
upstream. Local revocation behaviours:

- Disabling live fetch (`JOB_BOARDS_LIVE=false` or unsetting the
  per-provider slug) immediately moves every provider back to
  fixture-only on the next status snapshot.
- Restarting the process drops every in-memory `ApplicationPackage`
  by design. The decision is the in-memory `Map`; replacing it with
  durable storage requires the persistence ADR.
- Active workflows: none in this slice. When the orchestration
  runtime lands, revoking the integration must cancel any
  in-progress submission workflow before it reaches the approval
  gate.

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
