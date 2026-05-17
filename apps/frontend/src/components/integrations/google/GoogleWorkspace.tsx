import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type {
  CalendarEventSnippet,
  CalendarSnippetsResponse,
  DriveFileSnippet,
  DriveSnippetsResponse,
  GmailSnippet,
  GmailSnippetsResponse,
  GoogleStatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { formatRelative } from "../../../lib/util";
import { useFocus } from "../../focus/context";
import type { FocusSelection } from "../../focus/types";
import { useCommand } from "../../command/context";

/**
 * Cross-component signal: a successful reply (or any other Gmail
 * mutation that changes inbox state) should refetch the rail's
 * Gmail list so the unread tab reflects the new state immediately.
 *
 * Consumed by `GoogleRails` (re-fires its `gmail` fetches when the
 * key bumps) and triggered by renderers that mutate Gmail state
 * (e.g. `GmailMessageRenderer` after a confirmed send).
 */
interface InboxRefreshContextValue {
  /** Monotonic counter; bumps drive re-fetch of inbox snippets. */
  refreshKey: number;
  /** Bump the key so any inbox listeners refetch. */
  requestRefresh: () => void;
}

const InboxRefreshContext = createContext<InboxRefreshContextValue>({
  refreshKey: 0,
  requestRefresh: () => {},
});

export function InboxRefreshProvider({ children }: { children: ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const requestRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);
  const value = useMemo(
    () => ({ refreshKey, requestRefresh }),
    [refreshKey, requestRefresh],
  );
  return (
    <InboxRefreshContext.Provider value={value}>
      {children}
    </InboxRefreshContext.Provider>
  );
}

export function useInboxRefresh(): InboxRefreshContextValue {
  return useContext(InboxRefreshContext);
}

type InboxTab = "all" | "unread";

/**
 * Unread badge value. `null` means we don't have a fresh count yet
 * (loading, disconnected, or error). `{ value, atCap }` means we
 * counted `value` unread messages and `atCap` is true when the
 * backend's per-call limit (10) was hit — i.e. the real number may
 * be higher and the badge should render as "10+".
 */
type UnreadCount = { value: number; atCap: boolean } | null;

/** Per backend providers/google/surfaces.ts MAX_LIMIT. */
const UNREAD_COUNT_CAP = 10;

/**
 * GoogleRails — left-rail module that lists recent items from the
 * connected Gmail / Calendar / Drive surfaces. Items dispatch into
 * the Focus Panel via `useFocus()`; this module owns NO detail
 * rendering.
 *
 * The detail surfaces (Gmail message, Calendar event, Drive file)
 * live in `components/focus/renderers/*` and are looked up by kind
 * in `components/focus/registry.tsx`. Per root CLAUDE.md §13 there
 * is exactly one central detail surface (the Focus Panel) — never a
 * Google-specific one.
 *
 * History: until 2026-05-14 this file also hosted the monolithic
 * `GoogleWorkspace` component (rail + detail). That component was
 * removed when the generic Focus subsystem landed; its detail-
 * rendering responsibilities moved into the registry's renderers.
 */

export interface GoogleRailsProps {
  status: Loadable<GoogleStatusResponse>;
}

export function GoogleRails({ status }: GoogleRailsProps) {
  const { focus, toggleFocus } = useFocus();
  const { registerEntries } = useCommand();
  const { refreshKey, requestRefresh } = useInboxRefresh();
  const onSelectGmail = (id: string) =>
    toggleFocus({ kind: "gmail-message", id });
  const onSelectCalendar = (id: string) =>
    toggleFocus({ kind: "calendar-event", id });
  const onSelectDrive = (id: string) => toggleFocus({ kind: "drive-file", id });
  const idForKind = (kind: FocusSelection["kind"]): string | null =>
    focus && focus.kind === kind ? focus.id : null;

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
      setGmail({ state: "ok", value: disconnectedEnvelope() as GmailSnippetsResponse });
      setCalendar({ state: "ok", value: disconnectedEnvelope() as CalendarSnippetsResponse });
      setDrive({ state: "ok", value: disconnectedEnvelope() as DriveSnippetsResponse });
      return;
    }
    let cancelled = false;
    setCalendar({ state: "loading" });
    setDrive({ state: "loading" });
    void api.google
      .calendar(5)
      .then((v) => { if (!cancelled) setCalendar({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setCalendar(toErr(e)); });
    void api.google
      .drive(5)
      .then((v) => { if (!cancelled) setDrive({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setDrive(toErr(e)); });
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
        if (
          isUnread &&
          v.state === "connected" &&
          v.items.length === 0
        ) {
          setInboxTab("all");
        }
      })
      .catch((e) => { if (!cancelled) setGmail(toErr(e)); });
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

  // Surface the loaded snippets so the command parser can resolve
  // queries like "open my calendar event with John" or
  // "open the email from Acme".
  useEffect(() => {
    if (gmail.state !== "ok" || gmail.value.state !== "connected") return;
    return registerEntries(
      "gmail-message",
      gmail.value.items.map((m) => ({
        id: m.id,
        label:
          `${m.subject ?? ""} ${m.fromName ?? ""} ${m.fromAddress ?? ""}`.trim(),
      })),
    );
  }, [registerEntries, gmail]);

  useEffect(() => {
    if (calendar.state !== "ok" || calendar.value.state !== "connected") return;
    return registerEntries(
      "calendar-event",
      calendar.value.items.map((e) => ({
        id: e.id,
        label: `${e.summary ?? ""} ${e.locationPreview ?? ""}`.trim(),
      })),
    );
  }, [registerEntries, calendar]);

  useEffect(() => {
    if (drive.state !== "ok" || drive.value.state !== "connected") return;
    return registerEntries(
      "drive-file",
      drive.value.items.map((f) => ({ id: f.id, label: f.name })),
    );
  }, [registerEntries, drive]);

  return (
    <>
      <RailPanel
        title="Inbox"
        subtitle="Gmail"
        count={countOf(gmail)}
        state={panelStateOf(gmail)}
        headerExtra={
          <>
            <InboxTabs
              active={inboxTab}
              onChange={setInboxTab}
              disabled={!connected}
              unreadCount={unreadCount}
            />
            <ComposeButton
              connected={connected}
              onCompose={() =>
                toggleFocus({ kind: "gmail-compose", id: "new" })
              }
            />
          </>
        }
      >
        <GmailList
          data={gmail}
          tab={inboxTab}
          selectedId={idForKind("gmail-message")}
          onSelect={onSelectGmail}
          onMarkRead={onMarkRead}
          markPending={markPending}
          markedLocal={markedLocal}
          markErrorByRow={markErrorByRow}
        />
      </RailPanel>
      <RailPanel
        title="Calendar"
        subtitle="Upcoming"
        count={countOf(calendar)}
        state={panelStateOf(calendar)}
      >
        <CalendarList
          data={calendar}
          selectedId={idForKind("calendar-event")}
          onSelect={onSelectCalendar}
        />
      </RailPanel>
      <DriveLauncher
        state={panelStateOf(drive)}
        count={countOf(drive)}
        onOpen={() => toggleFocus({ kind: "drive-browse", id: "browse" })}
        active={focus?.kind === "drive-browse" || focus?.kind === "drive-file"}
      />
    </>
  );
}

/**
 * Drive launcher row — replaces the previous Drive list panel.
 * One-line clickable that opens the full Drive browser in the
 * Focus Panel. Keeps the rail short while still surfacing recent-
 * file count + connection state.
 */
function DriveLauncher({
  state,
  count,
  onOpen,
  active,
}: {
  state: "loading" | "ready" | "disconnected" | "error";
  count: number | null;
  onOpen: () => void;
  active: boolean;
}) {
  const sub =
    state === "ready"
      ? count != null
        ? `${count} recent`
        : "open"
      : state === "loading"
        ? "loading…"
        : state === "disconnected"
          ? "not connected"
          : "error";
  return (
    <button
      type="button"
      className={`gw-drive-launcher${active ? " active" : ""}`}
      onClick={onOpen}
      aria-label="Open Drive"
    >
      <span className="gw-drive-launcher-key">Drive</span>
      <span className="gw-drive-launcher-sub">{sub}</span>
      <span className="gw-drive-launcher-arrow" aria-hidden="true">↗</span>
    </button>
  );
}

// ---------- Rail chrome --------------------------------------------------

function RailPanel({
  title,
  subtitle,
  count,
  state,
  headerExtra,
  children,
}: {
  title: string;
  subtitle?: string;
  count: number | null;
  state: "loading" | "ready" | "disconnected" | "error";
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <article className={`waz-panel waz-panel-${state}`} aria-label={title}>
      <header className="waz-panel-head">
        <h3>{title}</h3>
        {subtitle ? <span className="waz-panel-sub">{subtitle}</span> : null}
        {headerExtra}
        {count !== null ? (
          <span className="rail-count">{count}</span>
        ) : null}
        <span
          className={`waz-panel-dot waz-panel-dot-${state}`}
          aria-hidden="true"
        />
      </header>
      <div className="waz-panel-body waz-panel-body-rail">{children}</div>
    </article>
  );
}

/**
 * All / Unread tabs for the Inbox rail. Wraps a `role="tablist"` so
 * screen readers identify the control, implements the roving-tabindex
 * pattern (only the selected tab is in the tab order; the others are
 * reached via Arrow keys), and exposes a small numeric badge on the
 * Unread tab so the count stays visible no matter which tab is
 * active. The tabs purposely live in the panel header — they don't
 * add a new row.
 *
 * Keyboard:
 *   - Arrow Left / Right  — move selection between tabs.
 *   - Home / End          — jump to first / last tab.
 *   - Enter / Space       — implicit via the native <button>.
 *
 * Roving tabindex semantics follow the WAI-ARIA Authoring Practices:
 * the focused tab activates on selection (no separate "manual"
 * activation step), since switching between two inbox filters is
 * cheap and matches a single mouse click.
 */
function InboxTabs({
  active,
  onChange,
  disabled,
  unreadCount,
}: {
  active: InboxTab;
  onChange: (next: InboxTab) => void;
  disabled: boolean;
  unreadCount: UnreadCount;
}) {
  const tabs: Array<{ id: InboxTab; label: string }> = [
    { id: "all", label: "All" },
    { id: "unread", label: "Unread" },
  ];
  const tabRefs = useRef<Record<InboxTab, HTMLButtonElement | null>>({
    all: null,
    unread: null,
  });
  // Track which tab should receive focus after a keyboard activation.
  // We only steal focus when the user navigated via keyboard, so a
  // pure click doesn't yank focus from wherever it was.
  const focusOnRenderRef = useRef<InboxTab | null>(null);
  useEffect(() => {
    const target = focusOnRenderRef.current;
    if (target === null) return;
    focusOnRenderRef.current = null;
    tabRefs.current[target]?.focus();
  }, [active]);

  const onKeyDown = (
    ev: ReactKeyboardEvent<HTMLButtonElement>,
  ): void => {
    if (
      ev.key !== "ArrowLeft" &&
      ev.key !== "ArrowRight" &&
      ev.key !== "Home" &&
      ev.key !== "End"
    ) {
      return;
    }
    ev.preventDefault();
    const idx = tabs.findIndex((t) => t.id === active);
    let nextIdx = idx;
    if (ev.key === "ArrowLeft") {
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    } else if (ev.key === "ArrowRight") {
      nextIdx = (idx + 1) % tabs.length;
    } else if (ev.key === "Home") {
      nextIdx = 0;
    } else if (ev.key === "End") {
      nextIdx = tabs.length - 1;
    }
    const next = tabs[nextIdx]!.id;
    if (next === active) return;
    focusOnRenderRef.current = next;
    onChange(next);
  };

  return (
    <div className="rail-tabs" role="tablist" aria-label="Inbox filter">
      {tabs.map((t) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`rail-inbox-tab-${t.id}`}
            aria-selected={selected}
            aria-controls="rail-inbox-list"
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            className={selected ? "rail-tab rail-tab-active" : "rail-tab"}
            onClick={() => {
              if (!selected) onChange(t.id);
            }}
            onKeyDown={onKeyDown}
          >
            <span className="rail-tab-label">{t.label}</span>
            {t.id === "unread" ? (
              <UnreadBadge count={unreadCount} />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Compose entry point. Lives in the Inbox rail header so it sits next
 * to the All / Unread tabs. Disabled (with an explanatory title) when
 * Google is not connected — the composer routes through Gmail send,
 * so a disconnected state would only produce a transient error.
 */
function ComposeButton({
  connected,
  onCompose,
}: {
  connected: boolean;
  onCompose: () => void;
}) {
  return (
    <button
      type="button"
      className="rail-compose"
      onClick={connected ? onCompose : undefined}
      disabled={!connected}
      aria-disabled={!connected}
      title={connected ? "Compose new email" : "Connect Google to compose"}
    >
      Compose
    </button>
  );
}

/**
 * Small numeric badge on the Unread tab. Renders only when the
 * count is known and non-zero; "atCap" prints "10+" to make clear
 * the real number may be higher than the per-call cap.
 */
function UnreadBadge({ count }: { count: UnreadCount }) {
  if (!count || count.value === 0) return null;
  const display = count.atCap ? `${count.value}+` : `${count.value}`;
  const aria = count.atCap
    ? `${count.value} or more unread`
    : `${count.value} unread`;
  return (
    <span className="rail-tab-count" aria-label={aria}>
      {display}
    </span>
  );
}

function panelStateOf(
  data: Loadable<{ state: "connected" | "disconnected" }>,
): "loading" | "ready" | "disconnected" | "error" {
  if (data.state === "loading") return "loading";
  if (data.state === "error") return "error";
  return data.value.state === "connected" ? "ready" : "disconnected";
}

// ---------- Per-surface lists --------------------------------------------

function GmailList({
  data,
  tab,
  selectedId,
  onSelect,
  onMarkRead,
  markPending,
  markedLocal,
  markErrorByRow,
}: {
  data: Loadable<GmailSnippetsResponse>;
  tab: InboxTab;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMarkRead: (id: string) => void;
  markPending: Set<string>;
  markedLocal: Set<string>;
  markErrorByRow: Map<string, string>;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) {
    return (
      <ListMuted
        text={tab === "unread" ? "No unread messages." : "Inbox is empty."}
      />
    );
  }
  return (
    <ul
      id="rail-inbox-list"
      className="gw-list"
      role="tabpanel"
      aria-label={tab === "unread" ? "Unread Gmail messages" : "Gmail messages"}
    >
      {items.map((m) => {
        const effectiveUnread = m.unread && !markedLocal.has(m.id);
        const error = markErrorByRow.get(m.id) ?? null;
        const pending = markPending.has(m.id);
        return (
          <li key={m.id} className="gw-row-li">
            <div
              role="button"
              tabIndex={0}
              className={m.id === selectedId ? "gw-row gw-row-active" : "gw-row"}
              onClick={() => onSelect(m.id)}
              onKeyDown={(ev) => {
                if (ev.target !== ev.currentTarget) return;
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onSelect(m.id);
                }
              }}
              aria-current={m.id === selectedId}
            >
              <GmailRow m={m} unread={effectiveUnread} />
              {effectiveUnread ? (
                <button
                  type="button"
                  className="gw-row-mark-read"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onMarkRead(m.id);
                  }}
                  disabled={pending}
                  aria-busy={pending}
                  aria-label={`Mark message from ${
                    m.fromName || m.fromAddress || "(unknown)"
                  } as read`}
                  title="Mark as read"
                >
                  {pending ? "…" : "✓"}
                </button>
              ) : null}
              {error ? (
                <p className="gw-row-mark-err err" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function GmailRow({ m, unread }: { m: GmailSnippet; unread: boolean }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className={unread ? "gw-from gw-from-unread" : "gw-from"}>
          {m.fromName || m.fromAddress || "(unknown)"}
        </span>
        <span className="gw-when">{formatRelative(m.receivedAt)}</span>
      </div>
      <div className="gw-row-line">
        <span className={unread ? "gw-subj gw-subj-unread" : "gw-subj"}>
          {m.subject || "(no subject)"}
        </span>
      </div>
      <div className="gw-row-snippet">{m.snippet}</div>
    </>
  );
}

function CalendarList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<CalendarSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="No upcoming events." />;
  return (
    <ul className="gw-list" aria-label="Upcoming calendar events">
      {items.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            className={e.id === selectedId ? "gw-row gw-row-active" : "gw-row"}
            onClick={() => onSelect(e.id)}
            aria-current={e.id === selectedId}
          >
            <CalendarRow e={e} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function CalendarRow({ e }: { e: CalendarEventSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className="gw-subj gw-subj-unread">{e.summary}</span>
        <span className={e.allDay ? "gw-tag" : "gw-tag gw-tag-time"}>
          {e.allDay ? "All day" : "Event"}
        </span>
      </div>
      <div className="gw-row-line gw-row-cal-meta">
        <span className="gw-when">
          {formatEventWindow(e.start, e.end, e.allDay)}
        </span>
        {e.locationPreview ? (
          <span className="gw-cal-loc" title={e.locationPreview}>
            · {e.locationPreview}
          </span>
        ) : null}
      </div>
    </>
  );
}

function DriveList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<DriveSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="No recent files." />;
  return (
    <ul className="gw-list" aria-label="Recent Drive files">
      {items.map((f) => (
        <li key={f.id}>
          <button
            type="button"
            className={f.id === selectedId ? "gw-row gw-row-active" : "gw-row"}
            onClick={() => onSelect(f.id)}
            aria-current={f.id === selectedId}
          >
            <DriveRow f={f} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function DriveRow({ f }: { f: DriveFileSnippet }) {
  const previewable = isImagePreviewMime(f.mimeType);
  return (
    <div className="gw-drive-row">
      {previewable ? (
        <img
          className="gw-drive-thumb"
          src={driveInlineUrl(f.id)}
          alt=""
          loading="lazy"
          aria-hidden="true"
        />
      ) : (
        <span className={`gw-drive-icon gw-drive-icon-${shortMime(f.mimeType).toLowerCase()}`}>
          {shortMime(f.mimeType)}
        </span>
      )}
      <div className="gw-drive-meta">
        <span className="gw-subj gw-subj-unread">{f.name}</span>
        <span className="gw-when">{formatRelative(f.modifiedAt)}</span>
      </div>
    </div>
  );
}

function isImagePreviewMime(mime: string): boolean {
  return (
    mime === "image/png" ||
    mime === "image/jpeg" ||
    mime === "image/gif" ||
    mime === "image/webp"
  );
}

function driveInlineUrl(fileId: string): string {
  return (
    `/api/google/drive/file/${encodeURIComponent(fileId)}/content` +
    `?disposition=inline`
  );
}

// ---------- Shared primitives -------------------------------------------

function ListSkeleton() {
  return (
    <ul className="gw-skeleton" aria-hidden="true">
      <li /> <li /> <li /> <li />
    </ul>
  );
}

function ListMuted({ text }: { text: string }) {
  return <p className="gw-list-msg muted">{text}</p>;
}

function ListError({ message }: { message: string }) {
  return (
    <p className="gw-list-msg err" role="alert">
      {message}
    </p>
  );
}

// ---------- Helpers ------------------------------------------------------

function disconnectedEnvelope() {
  return {
    state: "disconnected" as const,
    reason: "Google is not connected. Click 'Connect Google' to start consent.",
    timestamp: new Date().toISOString(),
  };
}

function countOf(
  data: Loadable<{ state: "connected" | "disconnected"; items?: unknown[] }>,
): number | null {
  if (data.state !== "ok") return null;
  if (data.value.state !== "connected") return null;
  return Array.isArray(data.value.items) ? data.value.items.length : 0;
}

function toErr(e: unknown): Loadable<never> {
  const { message, code } = errorMessage(e);
  return { state: "error", message, code };
}

function formatEventWindow(start: string, end: string, allDay: boolean): string {
  if (allDay) return `All day · ${start}`;
  const s = new Date(start);
  if (!Number.isFinite(s.getTime())) return start;
  const day = s.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const time = s.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const endTime = end
    ? new Date(end).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      })
    : "";
  return `${day} · ${time}${endTime ? ` – ${endTime}` : ""}`;
}

function shortMime(mime: string): string {
  if (!mime) return "FILE";
  if (mime.includes("spreadsheet")) return "XLS";
  if (mime.includes("document")) return "DOC";
  if (mime.includes("presentation")) return "PPT";
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("image")) return "IMG";
  if (mime.includes("video")) return "VID";
  if (mime.includes("audio")) return "AUD";
  if (mime.includes("folder")) return "DIR";
  if (mime.includes("zip") || mime.includes("compressed")) return "ZIP";
  return "FILE";
}
