# ADR-0013 — Durable job dismissal and persistent Jobs history view

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Wasif
- **Relates to:** [ADR-0005](./0005-job-boards-foundation.md),
  [ADR-0010](./0010-one-click-job-apply.md)

## Context

The compact Jobs rail evolved into a mixed surface: it tried to show
both "actionable new jobs" and "stuff Wasif just acted on" (applied,
needs-review, failed). That conflation made the rail noisier than it
should be and gave Wasif no first-class way to:

- Mark a posting as **not interested** so it stops resurfacing.
- Review what he has applied to without scanning a clogged rail.
- Undo a "not interested" decision that turned out to be wrong.

ADR-0005 introduced the canonical-jobs store and ADR-0010 made apply
one-click + durable. Dismissal stayed in-memory and per-session — i.e.
it didn't exist. Applied state was durable but the rail still
rendered it inline as "look what just happened" history.

A persistent, multi-agent OS must not lose intent between sessions.
"I told you I'm not interested in that one" needs to survive a
restart and dedup across providers, just like apply.

## Decision

1. **Add a durable `dismissed_jobs` table** keyed by
   `canonical_job_id` (UNIQUE) and mirroring the canonical row's
   `canonical_hash`. The hash mirror lets dismissals dedupe across
   provider rotations — if Lever stops surfacing a posting and
   Greenhouse picks it up under a new canonical row id but the same
   identity, the dismissal still applies.

2. **Two new low-risk action classes**, both audit-logged:

   | Action class                    | Risk | Reversibility | Approval |
   |---------------------------------|------|---------------|----------|
   | `jobs.application.dismiss`      | low  | reversible    | none     |
   | `jobs.application.restore`      | low  | reversible    | none     |
   | `jobs.application.dismissed.read` | low | reversible  | none     |

   Dismissal is purely local — it never touches a provider. Restore is
   an in-process delete of the dismissal row. Both are reversible by
   the operator from the history view.

3. **`/api/jobs/available` filters out dismissed canonical jobs** by id
   and by hash. Discovery still records sightings (audit / inventory),
   but the active feed no longer surfaces them. `AvailableJobsResponse`
   gains a `dismissedCount: number` companion to `appliedCount`.

4. **The compact Jobs rail shows only actionable new jobs.** The
   "trailing recent activity" block of applied/failed/needs-review
   rows is removed. Each rail row gets an inline **×** button that
   stops propagation (a misclick never opens detail) and persists the
   dismissal through `POST /api/jobs/canonical/:id/dismiss`.

5. **The Jobs header opens a persistent state view in the Focus Panel**
   (`{ kind: "jobs-history" }`). The view groups records into:
   *Applied*, *In progress*, *Needs attention*, *Failed*, and
   *Not interested* — the last carries an **Undo** per row that hits
   `POST /api/jobs/canonical/:id/restore`. Restore returns a
   `reappearsInFeed: boolean` that honestly reflects whether the
   canonical row is still present upstream; the UI surfaces that
   verdict to Wasif.

6. **Applied jobs cannot be dismissed.** The service refuses with
   `validation_error` when an `applied` record exists. Application
   history is the authoritative state there — dismissal is for jobs
   Wasif has not committed to.

## Consequences

- The rail is honest: every visible row is a job Wasif can act on.
  Persistent history lives behind a single click on the header, not
  stapled to the rail.
- Dismissal survives a server restart. Re-discovered duplicates from
  a different provider stay suppressed via the hash mirror.
- Audit invariants stay intact: every dismiss + every restore emits a
  structured entry under its own action class.
- The §12 floor is unchanged — none of these actions cross a
  provider boundary.

## Out of scope

- Reasons taxonomy (currently free-form bounded to 280 chars).
- ~~Standing "always-dismiss this employer" rules.~~ Built in
  [ADR-0014](./0014-standing-dismiss-rules.md).
- Reversing an `applied` state (still gated by a future ADR; the
  third-party POST is §12-deferred anyway).
- Surfacing dismissal metrics in any home-page summary card.

## Audit-log invariants preserved

- Every dismiss emits `actionClass: "jobs.application.dismiss"`,
  `outcome: "success"`, with `detail.canonicalJobId` +
  `detail.canonicalHash`. The free-form reason is captured as a length
  field; the text itself is on the durable row, not the audit entry.
- Every restore emits `actionClass: "jobs.application.restore"` with
  `detail.canonicalStillPresent` and `detail.suppressedByApplication`
  so the audit trail records whether the restore will actually
  resurface the job.
