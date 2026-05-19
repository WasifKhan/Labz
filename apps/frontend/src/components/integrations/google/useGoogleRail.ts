import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CalendarSnippetsResponse,
  DriveSnippetsResponse,
  GmailSnippetsResponse,
  GoogleStatusResponse,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { useInboxRefresh } from "./inboxRefresh";

/**
 * Inbox tab state. Default is `unread`; the rail silently flips to
 * `all` on first mount when the initial Unread fetch returns zero
 * items (see `defaultResolvedRef` below).
 */
export type InboxTab = "all" | "unread";

/**
 * Unread badge value. `null` means we don't have a fresh count yet
 * (loading, disconnected, or error). `{ value, atCap }` means we
 * counted `value` unread messages and `atCap` is true when the
 * backend's per-call limit (10) was hit — i.e. the real number may
 * be higher and the badge should render as "10+".
 */
export type UnreadCount = { value: number; atCap: boolean } | null;

/** Per backend providers/google/surfaces.ts MAX_LIMIT. */
export const UNREAD_COUNT_CAP = 10;

/**
 * Aggregate state for the Google rail block. Owns:
 *  - the three per-surface `Loadable<…>` envelopes,
 *  - the inbox tab + first-load fallback,
 *  - the standalone unread-count fetch,
 *  - the optimistic mark-as-read state machine.
 *
 * Network footprint: identical to the pre-split component —
 *   1. one Calendar fetch when `connected` flips true,
 *   2. one Drive fetch when `connected` flips true,
 *   3. one Gmail display fetch per (connected, tab, refreshKey),
 *   4. one Gmail unread-count fetch per (connected, refreshKey),
 *   5. one POST per mark-as-read click.
 * There is no interval / polling cycle today; the three rails were
 * already driven by event-shaped effects, not a shared timer, so the
 * shared hook keeps the same per-surface fetches inside one component
 * lifecycle without introducing a new loop. See the `useEffect`
 * dependencies below.
 */
export interface GoogleRailState {
  connected: boolean;
  gmail: Loadable<GmailSnippetsResponse>;
  unreadCount: UnreadCount;
  calendar: Loadable<CalendarSnippetsResponse>;
  drive: Loadable<DriveSnippetsResponse>;
  inboxTab: InboxTab;
  setInboxTab: (next: InboxTab) => void;
  markPending: Set<string>;
  markedLocal: Set<string>;
  markErrorByRow: Map<string, string>;
  onMarkRead: (id: string) => Promise<void>;
  /**
   * Bumps the shared inbox refresh key so the gmail display fetch
   * and unread-count fetch re-fire. Surfaced here so the inbox-rail
   * mark-as-read flow can request a sibling refresh without
   * re-importing the context hook.
   */
  requestRefresh: () => void;
}

export function useGoogleRail(
  status: Loadable<GoogleStatusResponse>,
): GoogleRailState {
  const { refreshKey, requestRefresh } = useInboxRefresh();

  // Optimistic mark-as-read state. `pending` shows a spinner on the
  // row, `markedLocal` flips the row's unread styling immediately, and
  // `errorByRow` surfaces a row-local error message when the API call
  // failed (the row is restored to unread automatically).
  const [markPending, setMarkPending] = useState<Set<string>>(new Set());
  const [markedLocal, setMarkedLocal] = useState<Set<string>>(new Set());
  const [markErrorByRow, setMarkErrorByRow] = useState<Map<string, string>>(
    new Map(),
  );

  const onMarkRead = useCallback(
    async (id: string) => {
      setMarkPending((prev) => new Set(prev).add(id));
      setMarkedLocal((prev) => new Set(prev).add(id));
      setMarkErrorByRow((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      try {
        const res = await api.google.gmailMarkRead(id);
        if (res.state !== "connected") {
          // Roll back the optimistic flip — surface the reason inline.
          setMarkedLocal((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          setMarkErrorByRow((prev) => new Map(prev).set(id, res.reason));
          return;
        }
        if (res.stillUnread) {
          setMarkedLocal((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          setMarkErrorByRow((prev) => new Map(prev).set(id, res.reason));
          return;
        }
        // Best-effort: bump the shared inbox key so other listeners
        // refetch and the unread badge updates from the source.
        requestRefresh();
      } catch (e) {
        setMarkedLocal((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setMarkErrorByRow((prev) =>
          new Map(prev).set(id, errorMessage(e).message),
        );
      } finally {
        setMarkPending((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [requestRefresh],
  );

  // Default the rail to Unread so the user lands on what most needs
  // attention. The first inbox fetch decides whether that's right:
  // if Unread is empty on initial load we silently flip back to All
  // (see the display-fetch effect below). After that first decision
  // the user's manual tab selection is sticky.
  const [inboxTab, setInboxTab] = useState<InboxTab>("unread");
  const defaultResolvedRef = useRef(false);
  const [gmail, setGmail] = useState<Loadable<GmailSnippetsResponse>>({
    state: "loading",
  });
  const [unreadCount, setUnreadCount] = useState<UnreadCount>(null);
  const [calendar, setCalendar] = useState<Loadable<CalendarSnippetsResponse>>({
    state: "loading",
  });
  const [drive, setDrive] = useState<Loadable<DriveSnippetsResponse>>({
    state: "loading",
  });

  const connected =
    status.state === "ok" && status.value.state === "connected";

  useEffect(() => {
    if (!connected) {
      setGmail({
        state: "ok",
        value: disconnectedEnvelope() as GmailSnippetsResponse,
      });
      setCalendar({
        state: "ok",
        value: disconnectedEnvelope() as CalendarSnippetsResponse,
      });
      setDrive({
        state: "ok",
        value: disconnectedEnvelope() as DriveSnippetsResponse,
      });
      return;
    }
    let cancelled = false;
    setCalendar({ state: "loading" });
    setDrive({ state: "loading" });
    void api.google
      .calendar(5)
      .then((v) => {
        if (!cancelled) setCalendar({ state: "ok", value: v });
      })
      .catch((e) => {
        if (!cancelled) setCalendar(toErr(e));
      });
    void api.google
      .drive(5)
      .then((v) => {
        if (!cancelled) setDrive({ state: "ok", value: v });
      })
      .catch((e) => {
        if (!cancelled) setDrive(toErr(e));
      });
    return () => {
      cancelled = true;
    };
  }, [connected]);

  // Gmail list refetches when the connection comes up, when the
  // inbox tab switches between All and Unread, and when any sibling
  // mutation (e.g. a confirmed reply) bumps the refresh key.
  //
  // First-load fallback: the rail starts on Unread. If the first
  // Unread fetch returns zero items, we silently flip back to All so
  // the user doesn't land on an empty pane on a quiet day. The
  // flip happens exactly once per mount — see `defaultResolvedRef`.
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    setGmail({ state: "loading" });
    const isUnread = inboxTab === "unread";
    void api.google
      .gmail(6, { unreadOnly: isUnread })
      .then((v) => {
        if (cancelled) return;
        setGmail({ state: "ok", value: v });
        if (defaultResolvedRef.current) return;
        defaultResolvedRef.current = true;
        if (isUnread && v.state === "connected" && v.items.length === 0) {
          setInboxTab("all");
        }
      })
      .catch((e) => {
        if (!cancelled) setGmail(toErr(e));
      });
    return () => {
      cancelled = true;
    };
  }, [connected, inboxTab, refreshKey]);

  // Standalone unread-count fetch — drives the badge on the Unread
  // tab so the count stays visible even while the All tab is active.
  // Capped at UNREAD_COUNT_CAP because the backend caps a single
  // recent-inbox call there; counts at the cap render as "10+".
  useEffect(() => {
    if (!connected) {
      setUnreadCount(null);
      return;
    }
    let cancelled = false;
    void api.google
      .gmail(UNREAD_COUNT_CAP, { unreadOnly: true })
      .then((v) => {
        if (cancelled) return;
        if (v.state === "connected") {
          setUnreadCount({
            value: v.items.length,
            atCap: v.items.length >= UNREAD_COUNT_CAP,
          });
        } else {
          setUnreadCount(null);
        }
      })
      .catch(() => {
        if (!cancelled) setUnreadCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [connected, refreshKey]);

  return {
    connected,
    gmail,
    unreadCount,
    calendar,
    drive,
    inboxTab,
    setInboxTab,
    markPending,
    markedLocal,
    markErrorByRow,
    onMarkRead,
    requestRefresh,
  };
}

// ---------- Shared helpers ----------------------------------------------

export function disconnectedEnvelope() {
  return {
    state: "disconnected" as const,
    reason: "Google is not connected. Click 'Connect Google' to start consent.",
    timestamp: new Date().toISOString(),
  };
}

export function countOf(
  data: Loadable<{ state: "connected" | "disconnected"; items?: unknown[] }>,
): number | null {
  if (data.state !== "ok") return null;
  if (data.value.state !== "connected") return null;
  return Array.isArray(data.value.items) ? data.value.items.length : 0;
}

export function panelStateOf(
  data: Loadable<{ state: "connected" | "disconnected" }>,
): "loading" | "ready" | "disconnected" | "error" {
  if (data.state === "loading") return "loading";
  if (data.state === "error") return "error";
  return data.value.state === "connected" ? "ready" : "disconnected";
}

function toErr(e: unknown): Loadable<never> {
  const { message, code } = errorMessage(e);
  return { state: "error", message, code };
}
