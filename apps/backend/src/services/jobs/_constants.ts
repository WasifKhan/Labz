/**
 * Intra-folder constants shared between `services/jobs/*` repos and
 * the `JobsService` composer. Underscore-prefixed: do not import from
 * outside `services/jobs/`.
 */

import type { JobApplicationStatus } from "@waz/contracts";

/**
 * Attempt states that count as "live" for the purpose of suppressing
 * a canonical job from the available feed. A canonical job with at
 * least one attempt in any non-blocking state is still applyable.
 *
 *   - `skipped_duplicate` — never user-visible; collapsed before
 *     reaching the feed.
 *   - `failed` — user can retry; the job reappears in the feed.
 *
 * Every other state — `applying`, `applied`, `needs_user_review`,
 * `needs_user_action`, etc. — is "live" and suppresses the row.
 *
 * The exhaustive complement (`LIVE_ATTEMPT_BLOCKING_STATES`) is the
 * easier list to enumerate, but `JobApplicationStatus` is the source
 * of truth for the universe of states. Both names are exported so
 * callers can pick whichever reads more naturally at their site.
 */
export const NON_BLOCKING_ATTEMPT_STATES: ReadonlySet<JobApplicationStatus | string> =
  new Set<JobApplicationStatus | string>([
    "skipped_duplicate",
    "failed",
  ]);
