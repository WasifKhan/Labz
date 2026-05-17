import { useEffect, useRef, useState } from "react";

import { api } from "../api";
import {
  generateWakeupGreeting,
  type GreetingContext,
  type WakeupGreeting,
} from "../util/greeting";

export interface WakeupOptions {
  /** Display name from `/api/status`. Null when not yet loaded. */
  userName: string | null | undefined;
  /** App mode ("dev" via `?dev=1`, else "prod"). */
  appMode?: "prod" | "dev";
  /**
   * Skip the data fetches and generate the greeting immediately from
   * the base context. Used when the backend is known-down or Google
   * isn't connected.
   */
  skipFetches?: boolean;
  /**
   * Hard cap on how long we'll wait for app-state data before
   * generating the greeting from whatever's arrived. Default 800ms —
   * a deliberate trade between "feels alive" and "feels contextual".
   * Tests pass 0 to commit synchronously.
   */
  maxWaitMs?: number;
}

/**
 * One-shot hook that produces the wakeup greeting after the earlier
 * of:
 *   (a) all four app-state fetches resolved (any may fail silently), or
 *   (b) `maxWaitMs` elapsed.
 *
 * The greeting is generated exactly once per mount; if a later fetch
 * arrives after the cap, it is discarded. This keeps the wakeup line
 * stable — it must not flicker as data streams in.
 *
 * Errors are deliberately swallowed: this is a non-critical surface,
 * and a failed approvals fetch (for example) must not block or
 * change the greeting.
 */
export function useWakeupGreeting(opts: WakeupOptions): WakeupGreeting | null {
  const [greeting, setGreeting] = useState<WakeupGreeting | null>(null);
  const latchedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const maxWait = opts.maxWaitMs ?? 800;
    const collected: GreetingContext = {
      userName: opts.userName ?? null,
      appMode: opts.appMode,
    };

    function commit() {
      if (cancelled || latchedRef.current) return;
      latchedRef.current = true;
      setGreeting(generateWakeupGreeting(collected));
    }

    if (opts.skipFetches) {
      commit();
      return () => {
        cancelled = true;
      };
    }

    let pending = 4;
    function maybeCommit() {
      pending -= 1;
      if (pending <= 0) commit();
    }

    void api.google
      .gmail(20)
      .then((res) => {
        if (cancelled || latchedRef.current || res.state !== "connected") return;
        collected.unreadEmailCount = res.items.filter((i) => i.unread).length;
      })
      .catch(() => {})
      .finally(maybeCommit);

    void api.google
      .calendar(1)
      .then((res) => {
        if (cancelled || latchedRef.current || res.state !== "connected") return;
        const next = res.items[0];
        if (next) {
          collected.nextCalendarEvent = {
            title: next.summary,
            startsAt: new Date(next.start),
          };
        } else {
          collected.nextCalendarEvent = null;
        }
      })
      .catch(() => {})
      .finally(maybeCommit);

    void api.jobs
      .available(10)
      .then((res) => {
        if (cancelled || latchedRef.current) return;
        collected.pendingJobsCount = res.jobs.length;
      })
      .catch(() => {})
      .finally(maybeCommit);

    void api.approvals
      .pending()
      .then((res) => {
        if (cancelled || latchedRef.current) return;
        collected.pendingActionsCount = res.approvals.length;
      })
      .catch(() => {})
      .finally(maybeCommit);

    const timer = window.setTimeout(commit, maxWait);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Mount-only effect by design — the greeting is a one-shot. We
    // intentionally do not re-run when `opts` changes; the parent
    // remounts WazHeader if it wants a fresh greeting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return greeting;
}
