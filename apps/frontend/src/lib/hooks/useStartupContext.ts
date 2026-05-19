import { useEffect, useState } from "react";
import type { StartupContextResponse } from "@labz/contracts";

import { api, type Loadable } from "../api";

/**
 * Startup-context hook (ADR-0021).
 *
 * Fires once on mount and exposes a `Loadable` so the consumer can
 * render the "Loading your context…" state without flicker. The
 * bundle itself is server-built from local SQLite; the call is
 * fast and degrades gracefully when memory is empty (every field
 * is just an empty array).
 *
 * The hook intentionally does not refetch on focus — the backend
 * is the source of truth, but the user-visible bundle only needs
 * to be assembled once per app load. Future memory writes will be
 * reflected when the user reloads.
 */
export function useStartupContext(): Loadable<StartupContextResponse> {
  const [state, setState] = useState<Loadable<StartupContextResponse>>({
    state: "loading",
  });
  useEffect(() => {
    let cancelled = false;
    void api.context
      .startup()
      .then((value) => {
        if (cancelled) return;
        setState({ state: "ok", value });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setState({ state: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}
