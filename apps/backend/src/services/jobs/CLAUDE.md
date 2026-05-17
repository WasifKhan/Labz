# services/jobs/ — Scoped Claude Operating Context

Inherits from [`../CLAUDE.md`](../CLAUDE.md). Read it first.

## Class-with-`DatabaseHandle` convention

Repository / store classes in this folder follow a fixed shape:

1. **Naming.** SQLite-backed read/write classes end in `Repository`
   (`CanonicalJobRepository`, `ApplicationAttemptRepository`,
   `DismissedJobsRepository`, `DismissRulesRepository`). Pluggable
   storage adapters end in `Store`
   (`SqliteUrlVerdictStore`). `*Service` is reserved for the public
   composition seam in [`../jobs.ts`](../jobs.ts).
2. **Constructor takes `DatabaseHandle` first.** Additional
   dependencies (e.g. a sibling repo, a `JobUrlValidator`) follow.
3. **Private `*Row` interface + private `materialize` method.** Row
   types mirror the SQLite schema; `materialize` maps a row (plus any
   joined sources) into the public `@waz/contracts` shape. Never
   leak `*Row` types across the class boundary.
4. **Pure helpers live outside the class.** Normalization, hashing,
   rule evaluation, validation — anything that doesn't touch
   `this.db` — lives as a free function or in a sibling module
   (`canonical-identity.ts` for the identity stack;
   `matchesDismissRule` / `prepareDismissRuleInput` in
   `dismiss-rules.ts` as module-level exports). The repository is
   persistence-only.
5. **Business logic lives in `JobsService`, not the repo.**
   Per-company caps, recent-window policy, attempt-state policy
   (`_constants.ts:NON_BLOCKING_ATTEMPT_STATES`), audit emission,
   approval gating, and risk classification all happen in
   [`../jobs.ts`](../jobs.ts). Repos return raw rows or
   already-validated inputs; the rollup, the filter math, the
   `ValidationError`s, and the `audit.append(...)` calls happen at
   the service layer.
6. **Intra-folder privates use the `_underscore.ts` prefix.**
   `_constants.ts`, `_browser-captcha.ts`, `_jobid.ts`, `_progress.ts`.
   Do not import an `_x.ts` file from outside `services/jobs/`.

A change that adds raw SQL to `JobsService`, adds policy
(state lists, normalization, validation) to a repository, or imports
an `_underscore.ts` from outside this folder is a regression.
Reviewers must reject it.
