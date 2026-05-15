# ADR-0014 — Standing dismiss rules ("block all from X")

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Wasif
- **Relates to:** [ADR-0005](./0005-job-boards-foundation.md),
  [ADR-0010](./0010-one-click-job-apply.md),
  [ADR-0013](./0013-job-dismissal-and-history.md)

## Context

ADR-0013 made one-off "not interested" dismissals durable. The next
gap is the saved-filter case: when Wasif knows he is never interested
in a specific employer, dismissing every posting one at a time is
busywork. He should be able to say "block all from <Company>" once
and have the rule apply to every current and future canonical row.

Two related UX gaps come along for the ride:

- **Reason capture.** The X button immediately dismissed with a null
  reason; there was no UI to record the *why* even though the durable
  row supports it.
- **Friction.** A separate destination ("settings" / "preferences")
  for managing employer blocks would add a new vertical row to the
  home page (root `CLAUDE.md` §13). The history view is already the
  right place — it's where every other persistent jobs state lives.

## Decision

1. **New durable table `dismiss_rules`** keyed by `(kind, match_value)`
   UNIQUE. The first supported `kind` is `"company"`, matched against
   the normalized canonical company string (the same `normalizeCompany`
   the cross-board dedup hash uses, so `"Acme, Inc."` and `"Acme"` map
   to one rule). `display_value` keeps the operator's casing for the
   history view; matching uses only `match_value`.

2. **Three new low-risk action classes**, all audit-logged:

   | Action class                          | Risk | Reversibility |
   |---------------------------------------|------|---------------|
   | `jobs.standing_rule.create`           | low  | reversible    |
   | `jobs.standing_rule.delete`           | low  | reversible    |
   | `jobs.standing_rule.read`             | low  | reversible    |

   None require approval — a rule is a local read-time filter that
   never touches a provider.

3. **Three new endpoints under `/api/jobs/standing-rules`** (GET list,
   POST create, DELETE :id). Create is idempotent: re-creating an
   equivalent rule returns the existing row with `created: false`.
   The audit detail records `created`, so a no-op is distinguishable
   from a fresh insert.

4. **Read-time filter, not write-time tagging.** `listAvailableJobs`
   loads active rules and applies a set-difference against the
   canonical-jobs list. The response carries
   `standingRuleSuppressedCount` so the home page can show "N hidden
   by rule" honestly. Removing a rule lets matching rows reappear on
   the next call — no synthetic dismissal rows to garbage-collect.

5. **Apply never re-checks the rule.** A user-initiated apply against
   a rule-blocked canonical row succeeds, with a warning attached to
   `ApplyCanonicalResponse.warnings` that names the active rule. The
   rationale: the rule says "don't show me these"; if Wasif found the
   posting by other means and clicked Apply, he has explicitly opted
   in. We do not auto-remove the rule; he can do that from the
   history view.

6. **Two UI surfaces, no new home-page rows:**

   - **Reason popover on ×.** The rail's × no longer dismisses
     immediately. It opens an inline popover anchored to the button
     with: a 280-char textarea for the optional reason, a checkbox
     "Also future jobs from <Company>" that creates a standing rule
     with the same reason, and Cancel / Dismiss buttons. Esc and
     click-outside cancel without dismissing.
   - **Jobs history additions.** Each dismissed row gets a
     "Block all" button (creates a rule for that employer) plus the
     existing Undo; a new "Standing rules" section lists active rules
     with per-row Remove. The dismissed-job button switches to
     "Blocked" when an active rule already covers the company.

## Consequences

- One click can now hide an entire employer durably. Subsequent
  discovery cycles never resurface them.
- Dismissals carry the operator's reason verbatim on the durable row
  (still capped at 280 chars). The audit log records the length only,
  not the text, matching the §5 minimisation rule.
- Re-creating a rule the user already has does not error or duplicate
  — it returns the existing row. Casing variants collapse via the
  same normalization as the canonical-jobs hash.
- A rule never blocks an explicit apply click. The user remains the
  override of last resort; the rule's job is filtering noise, not
  blocking action.

## Out of scope

- Other rule kinds (`title_pattern`, `location_pattern`,
  `min_compensation`, …). The table shape can carry them without DDL
  change, but every new kind needs its own ADR.
- Standing "always apply" rules. Auto-apply across an employer crosses
  the §12 boundary in spirit — apply is the action that, on a future
  ADR, will produce real provider POSTs.
- Rule expiry / TTL. Rules persist until removed.

## Audit-log invariants preserved

- Every rule create emits `actionClass: "jobs.standing_rule.create"`
  with `detail.ruleId`, `detail.kind`, `detail.matchValue`,
  `detail.created`, `detail.matchedActiveJobs`, and `detail.hasReason`.
  Free-form reason text stays out of the audit detail; the audit
  entry records only its presence.
- Every rule delete emits `actionClass: "jobs.standing_rule.delete"`
  with `detail.ruleId`, `detail.kind`, `detail.matchValue`.
- Apply outcomes that overrode an active rule carry the rule-override
  warning in the response body. The audit invariant is unchanged: the
  apply itself still emits its existing
  `jobs.application.apply` / `jobs.application.submit` entries.
