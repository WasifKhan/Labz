# ADR-0010 — One-click job-apply (CLAUDE.md §5.2 carve-out)

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Wasif
- **Supersedes (partial):** [ADR-0005 §5](./0005-job-boards-foundation.md) — the
  `jobs.application.submit` risk classification.

## Context

[ADR-0005](./0005-job-boards-foundation.md) registered
`jobs.application.submit` as **high-risk + `requiresFreshApproval: true`**
on the principle that any third-party POST against an applicant tracking
system is irreversible. Root [`CLAUDE.md`](../../CLAUDE.md) §5.2 reinforces
that: any high-risk action requires an explicit per-action approval.

In practice the apply flow Wasif operates is:

1. Curate a list of jobs Waz pre-vetted.
2. Click **Apply** on the row he wants.
3. Waz attaches the configured resume + profile and stages the
   application.

The per-action approval was supposed to be the safety net. In the actual
UX it is **not** acting as one:

- The operator has already confirmed intent by clicking Apply on a
  specific row.
- The approval card surfaces nothing the row didn't already show
  (title, company, prepared package preview).
- The §12 floor — code-level deferral of the actual third-party POST —
  is independent of the approval and remains the substantive safety
  guarantee.
- The friction the approval imposes is "click twice to do one thing,"
  which reliably trains operators to grant without reading.

The substantive risks that the approval gate exists to mitigate are
**still mitigated** without it:

- Wrong recipient — N/A. The canonical job ID is the address.
- Wrong content — the candidate package is built from configured,
  attributed sources (Wasif's profile + Drive resume). It cannot
  fabricate.
- Irreversible external state — **still §12-blocked at code level.**
  Real third-party POSTs do not happen in this slice. A future
  per-provider+account ADR is required before they do; reclassifying
  them is **explicitly out of scope of this ADR**.
- Misclassification — the apply flow refuses to proceed when required
  fields are missing (no resume, missing email). Those land in
  `needs_user_review` state with a concrete reason. That gate stays.

## Decision

1. **Reclassify** the following action classes:

   | Action class                       | Before                       | After                |
   |------------------------------------|------------------------------|----------------------|
   | `jobs.application.apply`           | high · fresh-approval        | **low · no approval** |
   | `jobs.application.submit`          | high · fresh-approval        | **low · no approval** |

   Audit-log obligations are unchanged: every apply attempt and every
   submit attempt still produces a structured entry under the same
   action class strings.

2. **Root `CLAUDE.md` §5.2** is amended with a single named carve-out
   for `jobs.application.*`. No other action class gains a default
   exception; this is not a general weakening of the approval gate.

3. **Root `CLAUDE.md` §12** is amended: "applying to jobs" moves out
   of the implicit-block list. The third-party POST itself remains
   §12-blocked at code level (the `submission-deferred` state) until
   a future per-provider+account ADR authorizes a specific pairing.

4. **The honest UI state for a one-click apply** is:

   ```
   Apply → Applying… → ✓ Applied (submission staged — §12-deferred)
   ```

   No "Confirm" intermediate. No approval inbox card for the apply
   action class. The audit log carries the full record.

   The `Applying…` transient is **not** a fake spinner: the backend
   records a durable, ordered `progressSteps[]` list on the
   `ApplicationRecord` (contract: `ApplicationProgressStep`). The
   steps are:

   ```
   preparing → resolving_resume → packaging → submitting → submitted
                                                          → failed       (terminal)
                                                          → needs_review (terminal,
                                                            replaces submitting
                                                            when prereqs are missing)
   ```

   The UI consumes that array — rail rows show the active step as
   compact inline copy, the Focus Panel job-detail view renders the
   full vertical step indicator. Refresh during/after an apply
   replays the trail from the persisted row, never an animation.
   No step transitions to `done` unless the backend actually reached
   it.

5. **Lifting §12 (the real-POST block) remains a high-risk decision.**
   The action class that names the eventual real-POST surface
   (a per-provider class, e.g. `jobs.greenhouse.application.submit`)
   MUST be registered as high-risk + fresh-approval when introduced.
   That ADR will say so explicitly.

## Consequences

- The apply flow is genuinely one-click. Wasif clicks once; Waz
  stages the application; the row transitions to `applied`.
- The `ApprovalInbox` no longer receives `jobs.application.submit`
  approval requests. (It still receives Gmail-send, Drive-delete,
  calendar-mutation, etc., which keep their `requiresFreshApproval`
  classification — root `CLAUDE.md` §5.4 stays in force everywhere
  else.)
- An attacker who can trigger an apply click cannot exfiltrate or
  externally transmit data: the §12 floor still prevents any real
  POST. They can fill the local audit log with apply attempts; that
  is the same blast radius as any other low-risk action.
- The historical legacy `ApprovalRequiredError` path on
  `POST /api/jobs/applications/:id/submit` is removed. Callers that
  previously polled for the approval id now receive a `200` with
  `state: "submission-deferred"` directly. Test fixtures and
  documentation that asserted the 409 path are updated alongside
  this ADR.

## Out of scope

- Lifting the §12 floor on real third-party POSTs (still gated by a
  future per-provider+account ADR).
- Reclassifying any other action class. The carve-out is named and
  scoped — `jobs.application.*`, nothing else.
- Standing approvals as a general concept (`docs/context/open-questions.md`).

## Related decisions

- [ADR-0013](./0013-job-dismissal-and-history.md) extends the
  `jobs.application.*` family with `dismiss` / `restore` (both low,
  reversible, no approval) and moves the applied/dismissed history
  surface out of the compact rail and into a Focus-Panel renderer.
  ADR-0013 does not change anything ADR-0010 fixed about apply.

## Audit-log invariants preserved

- Every apply attempt continues to emit `actionClass:
  "jobs.application.apply"` entries with `outcome` in
  {`success`, `failure`, `partial`}.
- Every staged submission continues to emit
  `actionClass: "jobs.application.submit"` with
  `outcome: "partial"` and `detail.stage: "submission_deferred"`.
- The approval-issued / approval-granted entries previously emitted
  by the gated flow are NOT emitted for `jobs.application.*` after
  this ADR. (They are still emitted for the other action classes
  that keep their approval gates.)
