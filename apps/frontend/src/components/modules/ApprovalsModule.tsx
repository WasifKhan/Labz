import { ErrorBoundary } from "../ErrorBoundary";
import { ApprovalInbox } from "../approvals/ApprovalInbox";

/**
 * Approvals rail module — wraps the existing ApprovalInbox in the
 * rail-module chrome so it sits alongside Google / Jobs / Finance
 * in the right rail. The inbox handles its own grant/deny UI; this
 * wrapper exists purely to give it the rail layout slot.
 *
 * Approvals are intentionally NOT routed through the Focus Panel —
 * they need to remain glanceable while the operator works on
 * something else, and decisions are time-sensitive. See the
 * principal-engineer pushback note in the layout change log.
 */
export function ApprovalsModule() {
  return (
    <section className="rail-module rail-module-approvals" aria-label="Approvals">
      <header className="rail-module-head">
        <h3>Approvals</h3>
      </header>
      <div className="rail-module-body">
        <ErrorBoundary label="Approval inbox">
          <ApprovalInbox />
        </ErrorBoundary>
      </div>
    </section>
  );
}
