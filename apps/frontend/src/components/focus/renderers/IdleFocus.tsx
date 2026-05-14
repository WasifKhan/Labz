import { WazPresence } from "../../WazPresence";

/**
 * Idle surface for the Focus Panel.
 *
 * Waz lives in the persistent header above this panel, so the idle
 * body is purely decorative — a large, calm presence orb that
 * anchors the workspace visually. No helper text, no "ask Waz
 * anything" microcopy — Wasif knows what the panel is.
 */
export function IdleFocus() {
  return (
    <div className="focus-idle" aria-hidden="true">
      <WazPresence state="idle" size={280} />
    </div>
  );
}
