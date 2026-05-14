import { ErrorBoundary } from "../../ErrorBoundary";
import { WazPresence, type WazState } from "../../WazPresence";
import { WazPrompt } from "../../WazPrompt";

/**
 * Idle state of the Focus Panel.
 *
 * Waz (presence orb + prompt input) is the central thing the user
 * sees when nothing else is selected — ADR-0007 keeps Waz as the
 * visual centerpiece, and root `CLAUDE.md` §13 keeps the chat entry
 * point always reachable from the home screen.
 */
export interface IdleFocusProps {
  wazState: WazState;
  onWazStateChange: (s: WazState) => void;
  backendDown: boolean;
  /** Optional dev surface; rendered only when devMode is true. */
  dev?: React.ReactNode;
}

export function IdleFocus({
  wazState,
  onWazStateChange,
  backendDown,
  dev,
}: IdleFocusProps) {
  return (
    <div className="focus-idle">
      <WazPresence state={wazState} size={300} />
      <ErrorBoundary label="Waz prompt">
        <WazPrompt onStateChange={onWazStateChange} disabled={backendDown} />
      </ErrorBoundary>
      {dev ?? null}
    </div>
  );
}
