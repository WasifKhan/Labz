import type {
  PersonalContextSource,
  StatusResponse,
} from "@labz/contracts";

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
      <div id="labz-config-banner" className="config-banner config-banner-err" role="alert">
        <strong>Backend status unreachable.</strong>{" "}
        {status.message}{" "}
        <span className="muted">Check that the backend is running.</span>
      </div>
    );
  }
  const broken = personalSources.filter(
    (s) => s.required && s.state !== "ready",
  );
  const optional = personalSources.filter(
    (s) => !s.required && s.state !== "ready",
  );
  if (broken.length === 0 && optional.length === 0) return null;
  const isRequired = broken.length > 0;
  const rows = isRequired ? broken : optional;
  return (
    <div
      id="labz-config-banner"
      className={`config-banner ${isRequired ? "config-banner-warn" : "config-banner-muted"}`}
      role={isRequired ? "alert" : "status"}
    >
      <div className="config-banner-head">
        {isRequired ? (
          <>
            <strong>Required setup is incomplete.</strong>{" "}
            Labz can start, but core chat/personal context is degraded.
          </>
        ) : (
          <>
            <strong>Optional setup is incomplete.</strong>{" "}
            Labz is running; these providers unlock more features.
          </>
        )}
      </div>
      <ul className="config-banner-list">
        {rows.map((s) => (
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
