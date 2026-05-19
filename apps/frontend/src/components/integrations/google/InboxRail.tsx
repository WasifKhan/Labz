import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { GmailSnippet, GmailSnippetsResponse } from "@labz/contracts";

import { type Loadable } from "../../../lib/api";
import { formatRelative } from "../../../lib/util";
import { useCommand } from "../../command/context";
import { ListError, ListMuted, ListSkeleton, RailPanel } from "./_chrome";
import {
  countOf,
  panelStateOf,
  type InboxTab,
  type UnreadCount,
} from "./useGoogleRail";

/**
 * Inbox rail — Gmail list with All / Unread tabs, a Compose entry
 * point, and per-row inline mark-as-read. Pure render — all state
 * (tab, optimistic mark-read, fetch envelopes) lives in
 * `useGoogleRail` and is passed in by `GoogleRails`.
 */
export interface InboxRailProps {
  gmail: Loadable<GmailSnippetsResponse>;
  inboxTab: InboxTab;
  setInboxTab: (next: InboxTab) => void;
  unreadCount: UnreadCount;
  connected: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCompose: () => void;
  onMarkRead: (id: string) => void;
  markPending: Set<string>;
  markedLocal: Set<string>;
  markErrorByRow: Map<string, string>;
}

export function InboxRail({
  gmail,
  inboxTab,
  setInboxTab,
  unreadCount,
  connected,
  selectedId,
  onSelect,
  onCompose,
  onMarkRead,
  markPending,
  markedLocal,
  markErrorByRow,
}: InboxRailProps) {
  const { registerEntries } = useCommand();

  // Surface loaded snippets so the command parser can resolve
  // queries like "open the email from Acme".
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

  return (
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
          <ComposeButton connected={connected} onCompose={onCompose} />
        </>
      }
    >
      <GmailList
        data={gmail}
        tab={inboxTab}
        selectedId={selectedId}
        onSelect={onSelect}
        onMarkRead={onMarkRead}
        markPending={markPending}
        markedLocal={markedLocal}
        markErrorByRow={markErrorByRow}
      />
    </RailPanel>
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

  const onKeyDown = (ev: ReactKeyboardEvent<HTMLButtonElement>): void => {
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
            {t.id === "unread" ? <UnreadBadge count={unreadCount} /> : null}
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
  if (data.value.state === "disconnected")
    return <ListMuted text={data.value.reason} />;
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
              className={
                m.id === selectedId ? "gw-row gw-row-active" : "gw-row"
              }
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
