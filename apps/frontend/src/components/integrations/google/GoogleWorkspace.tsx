import type { GoogleStatusResponse } from "@labz/contracts";

import { type Loadable } from "../../../lib/api";
import { useFocus } from "../../focus/context";
import type { FocusSelection } from "../../focus/types";
import { CalendarRail } from "./CalendarRail";
import { DriveRail } from "./DriveRail";
import { InboxRail } from "./InboxRail";
import { useGoogleRail } from "./useGoogleRail";

// Re-export the inbox-refresh context so existing callers can keep
// importing `InboxRefreshProvider` / `useInboxRefresh` from the
// `integrations/google/GoogleWorkspace` path (and from the
// `integrations` barrel). The context itself lives in
// `./inboxRefresh.tsx` to break what would otherwise be a circular
// import between this shell and `useGoogleRail`.
export {
  InboxRefreshProvider,
  useInboxRefresh,
} from "./inboxRefresh";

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
 * Composition:
 *  - `useGoogleRail` owns ALL fetch + mutation state (Gmail display
 *    fetch, standalone unread-count fetch, Calendar fetch, Drive
 *    fetch, optimistic mark-as-read). One call per render keeps the
 *    network footprint identical to the pre-split monolith.
 *  - `InboxRail`, `CalendarRail`, `DriveRail` are pure render
 *    surfaces that consume slices of that state.
 *  - This shell only places the three rails in the order required by
 *    `feedback_google_rail_sizing` (Inbox > Calendar > Drive) and
 *    wires the Focus Panel callbacks.
 *
 * History: until 2026-05-14 this file also hosted a monolithic
 * `GoogleWorkspace` component (rail + detail). That component was
 * removed when the generic Focus subsystem landed; its detail-
 * rendering responsibilities moved into the registry's renderers.
 * Until 2026-05-17 the rail itself was still a 943-LOC monolith; it
 * was split into the three rails + shared hook documented above.
 */

export interface GoogleRailsProps {
  status: Loadable<GoogleStatusResponse>;
}

export function GoogleRails({ status }: GoogleRailsProps) {
  const { focus, toggleFocus } = useFocus();
  const rail = useGoogleRail(status);

  const idForKind = (kind: FocusSelection["kind"]): string | null =>
    focus && focus.kind === kind ? focus.id : null;

  return (
    <>
      <InboxRail
        gmail={rail.gmail}
        inboxTab={rail.inboxTab}
        setInboxTab={rail.setInboxTab}
        unreadCount={rail.unreadCount}
        connected={rail.connected}
        selectedId={idForKind("gmail-message")}
        onSelect={(id) => toggleFocus({ kind: "gmail-message", id })}
        onCompose={() => toggleFocus({ kind: "gmail-compose", id: "new" })}
        onMarkRead={rail.onMarkRead}
        markPending={rail.markPending}
        markedLocal={rail.markedLocal}
        markErrorByRow={rail.markErrorByRow}
      />
      <CalendarRail
        calendar={rail.calendar}
        selectedId={idForKind("calendar-event")}
        onSelect={(id) => toggleFocus({ kind: "calendar-event", id })}
      />
      <DriveRail
        drive={rail.drive}
        onOpen={() => toggleFocus({ kind: "drive-browse", id: "browse" })}
        active={focus?.kind === "drive-browse" || focus?.kind === "drive-file"}
      />
    </>
  );
}
