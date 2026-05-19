import type {
  HealthResponse,
  PersonalContextSource,
  StatusResponse,
} from "@labz/contracts";

import { type Loadable } from "../../lib/api";
import { ErrorBoundary } from "../system";
import { HealthModule } from "../modules/health/HealthModule";

/**
 * Bottom command bar — full-width strip docked under the rails.
 * Hosts the compact Health module on the left and a row of system
 * telemetry pills on the right. Replaces the previous center-column
 * bottom strip so the bottom corners of the viewport are filled
 * with meaningful glanceable data instead of empty space.
 */
export function StatusFooter({
  health,
  status,
}: {
  health: Loadable<HealthResponse>;
  status: Loadable<StatusResponse>;
}) {
  const personal = status.state === "ok" ? status.value.layers.personal : null;
  const sources = personal?.sources ?? [];
  const readySources = sources.filter((s) => s.state === "ready").length;
  const totalSources = sources.length;
  const backendOk = health.state === "ok";

  return (
    <footer className="labz-status-footer" aria-label="System status">
      <div className="labz-status-footer-health">
        <ErrorBoundary label="Health module">
          <HealthModule />
        </ErrorBoundary>
      </div>
      <div className="labz-status-footer-pills">
        <span
          className={`sys-pill sys-pill-${backendOk ? "ok" : "err"}`}
          title="Backend reachability"
        >
          <span className="sys-pill-dot" aria-hidden="true" />
          <span className="sys-pill-key">Backend</span>
          <span className="sys-pill-val">{backendOk ? "OK" : "down"}</span>
        </span>
        <SourcesPill
          sources={sources}
          readyCount={readySources}
          totalCount={totalSources}
        />
        <span className="sys-pill sys-pill-muted" title="Mode">
          <span className="sys-pill-key">Mode</span>
          <span className="sys-pill-val">single-user · Labeeb</span>
        </span>
      </div>
    </footer>
  );
}

/**
 * Sources pill with a hover popover that lists every personal-context
 * source by current state. Keyboard-accessible via :focus-within so
 * tabbing onto the pill opens the same tooltip a hover would.
 */
function SourcesPill({
  sources,
  readyCount,
  totalCount,
}: {
  sources: PersonalContextSource[];
  readyCount: number;
  totalCount: number;
}) {
  const allReady = totalCount > 0 && readyCount === totalCount;
  return (
    <span className="sys-pill-wrap">
      <button
        type="button"
        className={`sys-pill ${allReady ? "sys-pill-ok" : "sys-pill-warn"}`}
        aria-describedby="sources-popover"
        aria-label={`Sources ${totalCount > 0 ? `${readyCount} of ${totalCount} ready` : "none configured"}`}
      >
        <span className="sys-pill-dot" aria-hidden="true" />
        <span className="sys-pill-key">Sources</span>
        <span className="sys-pill-val">
          {totalCount > 0 ? `${readyCount}/${totalCount}` : "—"}
        </span>
      </button>
      <div
        id="sources-popover"
        className="sources-popover"
        role="tooltip"
      >
        <div className="sources-popover-head">
          {totalCount > 0
            ? `${readyCount} of ${totalCount} connected`
            : "No sources configured"}
        </div>
        {sources.length === 0 ? (
          <p className="sources-popover-empty">
            No personal-context sources are configured yet.
          </p>
        ) : (
          <ul className="sources-popover-list">
            {sources.map((s) => (
              <li key={s.id} className={`sources-popover-row state-${s.state}`}>
                <span className="sources-popover-dot" aria-hidden="true" />
                <span className="sources-popover-label">{s.label}</span>
                <span className="sources-popover-state">{s.state}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </span>
  );
}
