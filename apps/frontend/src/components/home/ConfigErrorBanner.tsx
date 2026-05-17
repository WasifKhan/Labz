import type {
  PersonalContextSource,
  StatusResponse,
} from "@waz/contracts";

import { type Loadable } from "../../lib/api";

export function ConfigErrorBanner({
  status,
  personalSources,
}: {
  status: Loadable<StatusResponse>;
  personalSources: PersonalContextSource[];
}) {
  if (status.state === "loading") return null;
  if (status.state === "error") {
    return (
      <div id="waz-config-banner" className="config-banner config-banner-err" role="alert">
        <strong>Backend status unreachable.</strong>{" "}
        {status.message}{" "}
        <span className="muted">Check that the backend is running.</span>
      </div>
    );
  }
  if (status.value.requiredIntegrationsReady) return null;

  const broken = personalSources.filter(
    (s) => s.required && s.state !== "ready",
  );
  return (
    <div id="waz-config-banner" className="config-banner config-banner-warn" role="alert">
      <div className="config-banner-head">
        <strong>Required personal integrations are not ready.</strong>{" "}
        Waz cannot answer personal questions until these are configured.
      </div>
      <ul className="config-banner-list">
        {broken.map((s) => (
          <li key={s.id}>
            <span className="config-banner-id">{s.label}</span>
            <span className={`config-banner-state state-${s.state}`}>{s.state}</span>
            <span className="config-banner-reason">{s.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
