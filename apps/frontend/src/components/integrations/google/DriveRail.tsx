import { useEffect } from "react";
import type { DriveSnippetsResponse } from "@labz/contracts";

import { type Loadable } from "../../../lib/api";
import { useCommand } from "../../command/context";
import { countOf, panelStateOf } from "./useGoogleRail";

/**
 * Drive rail — compact one-line launcher button. Clicking opens the
 * full Drive browser in the Focus Panel. The rail purposely does NOT
 * render a list of recent files; per `feedback_google_rail_sizing`,
 * Drive stays compact and never dominates the left rail.
 *
 * `drive` is the same envelope `useGoogleRail` exposes for the other
 * two rails; we read it only to (a) drive the count text on the
 * launcher and (b) register the loaded snippets with the command
 * parser so commands like "open the X.pdf in Drive" still resolve.
 */
export interface DriveRailProps {
  drive: Loadable<DriveSnippetsResponse>;
  active: boolean;
  onOpen: () => void;
}

export function DriveRail({ drive, active, onOpen }: DriveRailProps) {
  const { registerEntries } = useCommand();

  useEffect(() => {
    if (drive.state !== "ok" || drive.value.state !== "connected") return;
    return registerEntries(
      "drive-file",
      drive.value.items.map((f) => ({ id: f.id, label: f.name })),
    );
  }, [registerEntries, drive]);

  const state = panelStateOf(drive);
  const count = countOf(drive);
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
      <span className="gw-drive-launcher-arrow" aria-hidden="true">
        ↗
      </span>
    </button>
  );
}
