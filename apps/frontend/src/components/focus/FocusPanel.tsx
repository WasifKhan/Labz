import { useFocus } from "./context";
import { IdleFocus } from "./renderers/IdleFocus";
import { renderFocus } from "./registry";

/**
 * The central content surface beneath the persistent Waz header.
 *
 * Reads the current `FocusSelection` from the focus context. When the
 * selection is null, renders a calm idle surface (large presence orb,
 * no copy). Otherwise looks up the kind in the registry and renders
 * the matching component.
 *
 * Waz lives in `WazHeader` above this panel — clearing the focus does
 * not navigate back to a separate "Waz screen". There is no "Back to
 * Waz" affordance; the input bar overhead is always available, and
 * the Escape key (handled in FocusProvider) clears the selection.
 *
 * The renderer pattern means:
 *   - This file knows nothing about Gmail / Calendar / Jobs / etc.
 *   - Adding a new kind is a one-file change in `registry.tsx`
 *     plus a new component under `renderers/`.
 */
export function FocusPanel() {
  const { focus } = useFocus();
  return (
    <section
      className="focus-panel"
      aria-label="Active item"
      data-mode={focus ? "active" : "idle"}
    >
      <div className="focus-panel-body">
        {focus ? (
          <>
            <div className="focus-panel-kind muted" aria-hidden="true">
              {describeKind(focus.kind)}
            </div>
            {renderFocus(focus)}
          </>
        ) : (
          <IdleFocus />
        )}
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
    case "calendar-upcoming":
      return "Upcoming events";
    case "memory-search":
      return "Memory";
    case "drive-file":
      return "Drive file";
    case "job":
      return "Job posting";
    case "bank-account":
      return "Account";
    case "approval":
      return "Approval";
    case "profile":
      return "Profile";
    case "people":
      return "People";
    default:
      return kind;
  }
}
