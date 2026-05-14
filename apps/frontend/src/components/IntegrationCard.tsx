import type { ReactNode } from "react";

export type ConnectionState =
  | "loading"
  | "connected"
  | "disconnected"
  | "mocked"
  | "error";

export interface IntegrationCardProps {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  state: ConnectionState;
  stateNote?: string;
  /** Body content. Should be obviously labeled when content is stub/demo. */
  children: ReactNode;
  /** Optional dev/debug label rendered in the corner. */
  devLabel?: string;
}

const STATE_LABEL: Record<ConnectionState, string> = {
  loading: "Loading",
  connected: "Connected",
  disconnected: "Not connected",
  mocked: "Test mode",
  error: "Error",
};

export function IntegrationCard({
  title,
  subtitle,
  icon,
  state,
  stateNote,
  children,
  devLabel,
}: IntegrationCardProps) {
  return (
    <article
      className={`int-card int-state-${state}`}
      aria-label={`${title} — ${STATE_LABEL[state]}`}
    >
      <header className="int-card-head">
        <span className="int-card-icon" aria-hidden="true">
          {icon}
        </span>
        <div className="int-card-title">
          <h3>{title}</h3>
          {subtitle ? <p className="int-card-sub">{subtitle}</p> : null}
        </div>
        <span
          className={`int-pill int-pill-${state}`}
          title={stateNote ?? STATE_LABEL[state]}
        >
          {STATE_LABEL[state]}
        </span>
      </header>

      <div className="int-card-body">{children}</div>

      {devLabel ? (
        <footer className="int-card-foot">
          <span className="int-dev">{devLabel}</span>
        </footer>
      ) : null}
    </article>
  );
}
