import { useEffect, useState } from "react";
import type { SocialPlatform, SocialSummaryResponse } from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { isFocused, useFocus } from "../../focus/context";

const REFRESH_MS = 90_000;

const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  instagram: "Instagram",
  x: "X",
  youtube: "YouTube",
};

/**
 * Social rail module — compact per-platform snapshot for Instagram,
 * X, and YouTube. Click any platform row to open the platform-
 * scoped detail panel (feed + drafts + publish flow) in the Focus
 * Panel.
 */
export function SocialModule() {
  const [state, setState] = useState<Loadable<SocialSummaryResponse>>({
    state: "loading",
  });
  const { focus, toggleFocus } = useFocus();

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void api.social.summary().then(
        (v) => {
          if (!cancelled) setState({ state: "ok", value: v });
        },
        (e) => {
          if (cancelled) return;
          const { message, code } = errorMessage(e);
          setState({ state: "error", message, code });
        },
      );
    };
    load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  return (
    <section className="rail-module rail-module-social" aria-label="Social">
      <header className="rail-module-head">
        <h3>Social</h3>
      </header>
      <div className="rail-module-body">
        {state.state === "loading" ? (
          <p className="muted">Loading…</p>
        ) : state.state === "error" ? (
          <p className="error" role="alert">
            {state.message}
          </p>
        ) : (
          <ul className="rail-module-list">
            {state.value.summaries.map((s) => {
              const sel = {
                kind: "social" as const,
                id: s.platform,
                payload: { platform: s.platform },
              };
              const active = isFocused(focus, sel);
              return (
                <li key={s.platform}>
                  <button
                    type="button"
                    className={`rail-module-item ${active ? "active" : ""}`}
                    onClick={() => toggleFocus(sel)}
                  >
                    <span className="rail-module-item-primary">
                      {PLATFORM_LABEL[s.platform]}
                      {s.handle ? (
                        <span className="social-handle"> · @{s.handle}</span>
                      ) : null}
                      {s.isConnected ? null : (
                        <span className="rail-module-badge state-not-connected">
                          set up
                        </span>
                      )}
                    </span>
                    <span className="rail-module-item-secondary">
                      {s.followers != null
                        ? `${s.followers.toLocaleString()} followers`
                        : "—"}
                      {s.unreadMessages != null && s.unreadMessages > 0
                        ? ` · ${s.unreadMessages} new`
                        : ""}
                      {s.highlight ? ` · ${s.highlight}` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
