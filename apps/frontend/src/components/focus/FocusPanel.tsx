import { useFocus } from "./context";
import { IdleFocus, type IdleFocusProps } from "./renderers/IdleFocus";
import { renderFocus } from "./registry";

/**
 * The central interaction / viewing surface.
 *
 * Reads the current `FocusSelection` from the focus context. When the
 * selection is null, renders the idle Waz surface. Otherwise looks
 * up the kind in the registry and renders the matching component.
 *
 * The renderer pattern means:
 *   - This file knows nothing about Gmail / Calendar / Jobs / etc.
 *   - Adding a new kind is a one-file change in `registry.tsx`
 *     plus a new component under `renderers/`.
 *   - Removing or renaming a module never requires editing the Focus
 *     Panel.
 *
 * The wrapping `<section>` carries the layout chrome (border, scroll,
 * close affordance). Renderers focus on their own content.
 */
export interface FocusPanelProps {
  /** Idle-state props forwarded to `IdleFocus`. */
  idle: IdleFocusProps;
}

export function FocusPanel({ idle }: FocusPanelProps) {
  const { focus, clearFocus } = useFocus();
  return (
    <section
      className="focus-panel"
      aria-label="Focus panel"
      data-mode={focus ? "active" : "idle"}
    >
      {focus ? (
        <header className="focus-panel-head">
          <button
            type="button"
            className="focus-panel-close"
            onClick={clearFocus}
            aria-label="Return to Waz"
          >
            ← Back to Waz
          </button>
          <span className="focus-panel-kind muted">{describeKind(focus.kind)}</span>
        </header>
      ) : null}
      <div className="focus-panel-body">
        {focus ? renderFocus(focus) : <IdleFocus {...idle} />}
      </div>
    </section>
  );
}

function describeKind(kind: string): string {
  switch (kind) {
    case "gmail-message":
      return "Gmail message";
    case "calendar-event":
      return "Calendar event";
    case "drive-file":
      return "Drive file";
    case "job":
      return "Job posting";
    case "bank-account":
      return "Account";
    case "approval":
      return "Approval";
    default:
      return kind;
  }
}
