import { useState } from "react";
import type { StartupContextResponse } from "@labz/contracts";

import { type Loadable } from "../../lib/api";

/**
 * Compact strip under the config banners that shows what memory
 * Labz loaded on boot. While the bundle is loading it reads
 * "Loading your context…"; once ready it shows a tight one-liner
 * (e.g. "Loaded 12 memories · 3 recent conversations · 2 truth/diary
 * summaries"). Click to expand into the focus panel later — for now
 * the strip is informational only and self-dismisses when Labeeb
 * types or opens any rail item.
 */
export function StartupContextStrip({
  state,
}: {
  state: Loadable<StartupContextResponse>;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  if (state.state === "loading") {
    return (
      <div className="config-banner config-banner-muted" role="status" aria-live="polite">
        <span className="muted">Loading your context…</span>
      </div>
    );
  }
  if (state.state === "error") {
    // Don't shout at the user — startup context is best-effort.
    return null;
  }
  const v = state.value;
  const parts: string[] = [];
  if (v.durableMemory.length > 0) {
    parts.push(`${v.durableMemory.length} memor${v.durableMemory.length === 1 ? "y" : "ies"}`);
  }
  if (v.recentConversations.length > 0) {
    parts.push(
      `${v.recentConversations.length} recent conversation${v.recentConversations.length === 1 ? "" : "s"}`,
    );
  }
  if (v.driveTruth.length > 0) {
    parts.push(
      `${v.driveTruth.length} Drive truth/diary summar${v.driveTruth.length === 1 ? "y" : "ies"}`,
    );
  }
  if (v.openThreads.length > 0) {
    parts.push(`${v.openThreads.length} open thread${v.openThreads.length === 1 ? "" : "s"}`);
  }
  const sourceIssues = (v.sourceReadiness ?? []).filter((s) =>
    [
      "loading",
      "partial",
      "not-configured",
      "not-connected",
      "scope-missing",
      "empty",
      "error",
    ].includes(s.state),
  );
  if (sourceIssues.length > 0) {
    const loading = sourceIssues.some((s) => s.state === "loading");
    parts.push(
      loading
        ? "personal context loading"
        : `${sourceIssues.length} source${sourceIssues.length === 1 ? "" : "s"} need attention`,
    );
  }
  if (parts.length === 0) return null;
  return (
    <div className="config-banner config-banner-muted" role="status" aria-live="polite">
      <span className="muted">Loaded {parts.join(" · ")}.</span>
      <button
        type="button"
        className="config-banner-dismiss"
        aria-label="Dismiss startup context"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
    </div>
  );
}
