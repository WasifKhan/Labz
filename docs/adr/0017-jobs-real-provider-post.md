# ADR-0017 — Authorize real third-party POST for the jobs apply flow (all providers)

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** product-architect / backend-engineer

## Context

Until now, the apply flow stopped one step short of the wire:
[ADR-0010](./0010-one-click-job-apply.md) lifted the approval gate on
the one-click apply UX, but root [`CLAUDE.md §12`](../../CLAUDE.md#12)
still blocked the real outbound HTTP `POST` against any provider's
submit endpoint. The package transitioned to `submission-deferred`
and the durable apply record claimed `applied` without any wire
traffic ever leaving the process.

Wasif has now explicitly authorized real submit traffic — verbatim,
"for the job section (not just greenhouse), we are allowed to make
POST requests". This ADR records the lift, scopes it to the three
already-authorized providers (Greenhouse, Lever, Ashby), and names
the safety invariants that replace the §12 floor.

The §12 deferral was the single substantive guarantee for the apply
flow. We need a new set of named guarantees that protect Wasif from
the failure modes the deferral previously prevented: accidental
double-apply, silent wire failures, lost evidence of what was sent,
runaway local-dev test posts.

## Decision

Lift the §12 wire-POST block for the `jobs.application.*` action
class across **every supported job-board provider** (Greenhouse,
Lever, Ashby). The block is replaced by the following named
guarantees, encoded in code:

1. **One env gate, not many.** Real wire submit happens iff
   `JOB_BOARDS_LIVE=true`. Fixture mode (the default and the only
   acceptable mode in tests) records the same audit + state
   transitions but never issues a network call. There is no
   per-provider override — the gate is global so a local-dev
   slip-up cannot accidentally hit a single provider.

2. **One attempt per canonical job.** The existing
   `UNIQUE(canonical_job_id)` on `application_attempts`
   (ADR-0010 §4b) keeps the wire-submit path single-shot: a
   concurrent click race resolves at the DB layer and only the
   winner ever reaches the network. A POST that fails transitions
   the row to `failed` with the reason — retry is an explicit
   operator action.

3. **Full wire audit.** Every wire attempt — success OR failure —
   appends an audit entry with the provider, request method/URL
   (slug-stamped), HTTP status, response shape (counts, never raw
   bodies), and the resulting package state. The audit shape is
   defined in [`docs/security/audit-logging.md`](../security/audit-logging.md);
   no provider response body is ever logged verbatim, only its
   structured outcome.

4. **No secrets in the repo.** The three supported providers all
   expose a public, embedding-intended submit endpoint that does not
   require authenticated tokens for the operator's own apply flow.
   The implementation calls those endpoints without sending any
   stored token. If a future provider needs auth, it requires its
   own follow-up ADR and the secrets-backend item from
   [ADR-0001](./0001-decisions-deferred.md) §6.

5. **No new approval gate.** ADR-0010's named carve-out from
   §5.2 still applies. The wire submit happens on the operator's
   apply click; there is no second confirm prompt, no fresh
   approval. The §5.2 carve-out is now backed by audit + idempotency
   instead of by the §12 deferral.

### Code surface

- `apps/backend/src/services/jobs/wire-submit.ts` — per-provider
  POST helpers + a small `submitToProvider` dispatcher. Pure of
  state; takes the prepared `ApplicationPackage` + a resolved
  resume blob (or null) + the live-mode flag and returns a
  `WireSubmitOutcome`.
- `JobProvider.submitApplication(input)` — new interface method on
  every provider. Implementers are the only place the actual
  `fetch(url, { method: "POST", body: ... })` call lives.
- `JobsService.submitApplication` — when `config.jobs.liveFetch` is
  true, runs the wire submit, audits the outcome, and transitions
  the package + apply record to either `submitted` or
  `submission-failed`. When false, behaves as before: records a
  `submission-deferred` entry and a clean reason string.
- `config.jobs.submissionsAuthorized` — now true at the type level
  (was `false as const`). It remains informational; the actual gate
  is `liveFetch`.

### Contract changes

- `ApplicationSubmissionResponse.submitted: boolean` (was the
  literal `false`). True iff a 2xx wire response landed.
- `ApplicationPackageState` adds two values:
  - `"submitted"` — terminal positive after a real provider 2xx.
  - `"submission-failed"` — terminal negative; non-2xx, network
    failure, or unparseable response.
  `"submission-deferred"` remains valid and is still used in
  fixture mode.
- New `ApplicationSubmissionResponse.wire`:
  - `attempted: boolean`
  - `provider: JobProviderId | null`
  - `httpStatus: number | null`
  - `reason: string`
  - `endpointShape: string | null` (e.g. `"greenhouse:embedded-apply"`)

## Consequences

- **Wire traffic now reaches third parties.** `JOB_BOARDS_LIVE=true`
  + a real apply click sends a real POST. Local dev needs to leave
  this off (default) unless the operator is testing the end-to-end
  flow against a real public posting they're willing to actually
  apply to.
- **Audit shape grows.** A new optional `wire` block lands on the
  submission-related audit entries. The shape is structured and
  never includes raw response bodies (root `CLAUDE.md §5.3` —
  no logging of personal data).
- **One-attempt-per-canonical-job is now load-bearing.** A bug that
  weakened this would risk double-apply. Tests must keep covering
  this invariant.
- **§12 list shrinks by one bullet.** The "Real third-party `POST`
  against a job-board ATS" entry is removed; the
  affirmative-authorization paragraph at the bottom of §12 names
  this ADR.
- **No change to the ADR-0010 carve-out.** No second approval gate;
  no second consent screen. The substantive change is wire
  traffic, not UX.
- **No change to identity (ADR-0007).** Single user remains Wasif.
- **No change to dismissal / standing-rule semantics (ADR-0013/14)
  or ranking (ADR-0016).** Wire submit happens after all of those.
- Provider failure handling: a 4xx/5xx → `submission-failed`
  durable state with the reason; the rail card surfaces "Retry"
  exactly as it does for the existing `failed` status. Retries are
  user-initiated, never automatic.

## Alternatives considered

- **Per-provider ADRs (`ADR-0011`, `ADR-0012`, …).** Considered the
  previous §12 plan of "per-provider+account ADR before any wire
  traffic". Rejected for this lift: Wasif explicitly authorized the
  class-wide change, the three providers all expose embedding-style
  public submit endpoints, and the per-provider granularity provides
  no additional safety beyond what the code already enforces.
- **Keep §12 in place, add a separate dry-run flag.** Rejected. The
  whole point of the operator request is real wire traffic; a
  dry-run-only path would not satisfy it.
- **Headless-browser form fill.** Considered for providers without
  a documented POST endpoint. Rejected for this ADR — adds a heavy
  runtime dependency (Puppeteer / Playwright) and a new failure
  surface for marginal coverage gain. Falls outside the §12 lift
  scope and would need its own ADR.
- **Per-provider live toggles.** Rejected for the same reason as
  the per-provider ADRs — splits the surface area for no safety
  win, and adds three new env vars the operator must keep in sync.

## Open follow-ups

- Resume content fetch from Drive (currently best-effort: pass the
  Drive `webViewLink` as a URL field when the provider accepts one;
  otherwise the package warns and the wire path falls back to a
  no-resume submit which most providers reject — exactly the failure
  signal we want).
- Headless-browser fallback for providers / postings whose public
  endpoint is HTML-only (separate ADR).
- Per-employer "soft block" for repeated failed submits (e.g. "this
  ATS is rejecting every attempt — pause this company") — distinct
  from the standing dismiss rules in ADR-0014.
- Optional "preview wire request" surface on the focus view that
  shows the exact request body before the operator clicks apply.
  Not required by this ADR.
