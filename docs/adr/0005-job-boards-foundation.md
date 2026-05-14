# ADR-0005 — Job-boards read-only foundation integration (Greenhouse, Lever, Ashby)

- **Status:** Accepted — §5 partially superseded by [ADR-0010](./0010-one-click-job-apply.md)
- **Date:** 2026-05-13
- **Owner:** Wasif
- **Amended by:** [ADR-0010](./0010-one-click-job-apply.md) on 2026-05-14 —
  reclassified `jobs.application.apply` and `jobs.application.submit`
  from high-risk + `requiresFreshApproval: true` to **low-risk + no
  approval**. The §12 code-level deferral on real third-party POSTs
  is preserved.

## Context

The product vision (`docs/product/vision.md` and root `CLAUDE.md` §1)
expects Waz to eventually help find and apply to jobs. The foundation
slice needs a tangible read-only surface for three public job boards —
Greenhouse, Lever, Ashby — so the home page can display sample
listings, the orchestration agent has something concrete to compose
against, and the approvals flow has a realistic high-risk action class
to gate.

Per root `CLAUDE.md` §6 nothing about job-board endpoints, schemas, or
provider behaviour may be invented. The three providers all publish
**public, unauthenticated job-board APIs** intended for embedding on
careers pages. This ADR authorises read-only consumption of those
public surfaces only.

Per root `CLAUDE.md` §12 **applying to jobs** remains blocked. This
ADR explicitly does **not** authorise any third-party `POST`, even
behind an approval. A future ADR per provider+account pairing will be
required to lift that floor.

## Decision

1. **Authorized scopes (per-provider).**

   - **Greenhouse** — `GET https://boards-api.greenhouse.io/v1/boards/{slug}/jobs`
     and the corresponding per-job endpoint. Read-only. No authentication.
   - **Lever** — `GET https://api.lever.co/v0/postings/{company}?mode=json`
     and the per-posting endpoint. Read-only. No authentication.
   - **Ashby** — `GET https://api.ashbyhq.com/posting-api/job-board/{org}`
     and the per-posting endpoint. Read-only. No authentication.

   No provider is sent credentials. No provider is granted any other
   scope. Scope expansion (per-user reads, applicant reads, write
   endpoints) requires a new ADR.

2. **Provider seam.** Each provider is implemented behind a single
   `JobProvider` interface (see `apps/backend/src/providers/jobs/types.ts`).
   The backend never reaches into provider HTTP details — it goes
   through the seam. Replacing a provider, adding a new one, or
   migrating to the runtime gateway later are seam-level changes.

3. **Fixture-first.** Providers ship bundled, INVENTED fixture data
   that is the default mode. Live mode is opt-in via
   `JOB_BOARDS_LIVE=true` plus a per-provider public slug
   (`JOB_BOARDS_GREENHOUSE_BOARD`, `JOB_BOARDS_LEVER_COMPANY`,
   `JOB_BOARDS_ASHBY_ORG`). When live mode fails for any reason a
   provider transparently falls back to fixtures. This matches the
   "be safe, modular, and honest about limitations" rule in the
   foundation-slice brief.

4. **Application preparation.** The backend can build an
   `ApplicationPackage` (contact, resume reference, cover-letter
   reference, work-auth, custom answers, source/referral, EEO,
   explicit consent) locally. Preparation is **low-risk** —
   it performs no third-party call and stores nothing outside the
   running process.

5. **Submission stays §12-blocked.** The `jobs.application.submit`
   action class is registered as **high-risk** and
   `requiresFreshApproval: true`. Even when an approval is granted,
   the service records a `submission-deferred` state and audit entry
   instead of issuing a real third-party request. Lifting the floor
   requires a future ADR.

   > **Superseded by [ADR-0010](./0010-one-click-job-apply.md):** the
   > approval gate on `jobs.application.submit` and
   > `jobs.application.apply` was removed; both are now low-risk with
   > no fresh approval required. The §12 code-level deferral on real
   > third-party POSTs is unchanged — the audit entry / state
   > transition described above still happens, just without an
   > approval round-trip first.

6. **Resume / cover-letter handoff is by-reference.** The
   `ApplicationDocumentRef` type identifies a file that lives in
   Google Drive, a local fixture, or an explicit upload. The
   application package never inlines document content. When
   submissions are eventually authorised, the runtime gateway resolves
   the reference; the backend never reads a Drive blob into memory in
   this slice.

7. **Audit obligations.** Every read (status, listings, detail) and
   every application transition (prepare, approval-required, denied,
   expired, deferred) appends an audit entry via the shared audit log,
   per `docs/security/audit-logging.md`. Raw provider payloads are
   never replicated into the audit log — only counts, modes, and
   query shapes.

8. **In-memory storage.** Application packages live in the in-process
   `JobsService` map. They are NOT durable across restarts. The
   durable-storage decision is deferred (see `ADR-0001` items #2 and
   #11). Acceptable here because nothing here leaves the process.

## Consequences

- The home page can show three real sample cards (one per provider)
  end-to-end, including the application-prep dry-run.
- The approvals flow has a concrete high-risk action class to
  exercise without ever performing a real submission.
- Adding a fourth provider is a localised change behind the
  `JobProvider` interface.
- The submission floor is enforced by code, not by configuration —
  even an operator with the kill-switch on cannot trigger a real
  third-party `POST` until a future ADR authorises a specific
  provider+account pairing.

## Out of scope

- Provider write endpoints (apply, withdraw, edit answers).
- Provider account / candidate APIs that require authentication.
- Persistent storage of application packages.
- Personalised matching, ranking, or recommendation logic.
- Multi-account / multi-user behaviour.

## Open questions tracked elsewhere

- `ADR-0001` item #2 — persistence layer (will hold application
  packages once chosen).
- `ADR-0001` item #11 — audit-log durable backing.
- A future per-provider ADR before any real submission becomes
  authorised.
