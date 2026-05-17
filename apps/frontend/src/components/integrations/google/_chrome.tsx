import type { ReactNode } from "react";

/**
 * Internal rail chrome shared by `InboxRail`, `CalendarRail`, and
 * (historically) the Drive list panel. Not exported from the
 * `integrations/google` barrel — these are private to the rail
 * components.
 */
export function RailPanel({
  title,
  subtitle,
  count,
  state,
  headerExtra,
  children,
}: {
  title: string;
  subtitle?: string;
  count: number | null;
  state: "loading" | "ready" | "disconnected" | "error";
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className={`waz-panel waz-panel-${state}`} aria-label={title}>
      <header className="waz-panel-head">
        <h3>{title}</h3>
        {subtitle ? <span className="waz-panel-sub">{subtitle}</span> : null}
        {headerExtra}
        {count !== null ? <span className="rail-count">{count}</span> : null}
        <span
          className={`waz-panel-dot waz-panel-dot-${state}`}
          aria-hidden="true"
        />
      </header>
      <div className="waz-panel-body waz-panel-body-rail">{children}</div>
    </article>
  );
}

export function ListSkeleton() {
  return (
    <ul className="gw-skeleton" aria-hidden="true">
      <li /> <li /> <li /> <li />
    </ul>
  );
}

export function ListMuted({ text }: { text: string }) {
  return <p className="gw-list-msg muted">{text}</p>;
}

export function ListError({ message }: { message: string }) {
  return (
    <p className="gw-list-msg err" role="alert">
      {message}
    </p>
  );
}
