import { useCallback, useState } from "react";
import type {
  ApplicationRecord,
  CanonicalJob,
  ScoredCanonicalJob,
} from "@waz/contracts";

import { api, errorMessage } from "../api";
import { useFocus } from "../../components/focus/context";

/**
 * Shared one-click apply driver. Used by every surface that exposes an
 * Apply button — the Jobs rail (`JobsModule`), the Focus Panel detail
 * (`JobRenderer`), and any future entry point (command parser, history
 * row "retry", etc.). Centralising the call means:
 *
 *   - There is exactly one frontend path into
 *     `POST /api/jobs/canonical/:id/apply`. The backend already enforces
 *     one-attempt-per-canonical-job at the DB layer; the hook
 *     additionally enforces a stable idempotency key so retries from
 *     different surfaces collapse onto the same row.
 *   - When the caller dispatches from outside the Focus Panel, the
 *     hook *also* sets focus to the job so the center widget becomes
 *     the live application workspace (status, step trail, user-action
 *     prompts, validation verdict — everything `ApplicationExecutionView`
 *     renders). This is the durable home-page rule: complex flows live
 *     in the Focus Panel, not as inline rail expansions.
 *   - CAPTCHA / login / MFA blocks surface as
 *     `record.status === "needs_user_action"`. The hook does not retry,
 *     auto-resolve, or bypass — that's a backend concern (ADR-0019
 *     Band A solver path is gated server-side).
 *
 * Errors are captured per-job (network failures, 4xx from the API) so
 * each surface can render its own inline error pill without colliding
 * with a sibling apply attempt.
 */
export interface UseApplyToJobValue {
  /** Perform the apply for `job`. Resolves with the durable record or null on failure. */
  applyToJob: (
    job: CanonicalJob | ScoredCanonicalJob,
    options?: ApplyToJobOptions,
  ) => Promise<ApplicationRecord | null>;
  /** Set of canonical-job ids the hook is currently apply-calling for. */
  busyById: ReadonlySet<string>;
  /** Per-job error messages from the latest attempt (cleared on retry). */
  errorById: ReadonlyMap<string, string>;
}

export interface ApplyToJobOptions {
  /**
   * When true (default), the hook calls `setFocus({ kind: "job", ... })`
   * before the API call so the Focus Panel mounts `JobRenderer` and the
   * center widget becomes the live application workspace. The Focus
   * Panel's own Apply button passes `false` because the job is already
   * focused — re-setting it would no-op but would also overwrite any
   * payload the caller may have refreshed.
   */
  openCenterWidget?: boolean;
}

export function useApplyToJob(): UseApplyToJobValue {
  const { setFocus } = useFocus();
  const [busyById, setBusyById] = useState<Set<string>>(new Set());
  const [errorById, setErrorById] = useState<Map<string, string>>(new Map());

  const applyToJob = useCallback(
    async (
      job: CanonicalJob | ScoredCanonicalJob,
      options: ApplyToJobOptions = {},
    ): Promise<ApplicationRecord | null> => {
      const openCenterWidget = options.openCenterWidget !== false;
      if (openCenterWidget) {
        setFocus({
          kind: "job",
          id: job.id,
          payload: job,
          expectApplicationRun: true,
        });
      }
      setBusyById((prev) => {
        const next = new Set(prev);
        next.add(job.id);
        return next;
      });
      setErrorById((prev) => {
        if (!prev.has(job.id)) return prev;
        const next = new Map(prev);
        next.delete(job.id);
        return next;
      });
      try {
        const res = await api.jobs.applyCanonical(job.id, {
          idempotencyKey: `apply:${job.id}`,
        });
        return res.record;
      } catch (e) {
        const { message } = errorMessage(e);
        setErrorById((prev) => {
          const next = new Map(prev);
          next.set(job.id, message);
          return next;
        });
        return null;
      } finally {
        setBusyById((prev) => {
          if (!prev.has(job.id)) return prev;
          const next = new Set(prev);
          next.delete(job.id);
          return next;
        });
      }
    },
    [setFocus],
  );

  return { applyToJob, busyById, errorById };
}
