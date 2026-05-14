import { lazy, Suspense } from "react";

import type { FocusSelection } from "./types";

/**
 * Focus-panel renderer registry.
 *
 * `renderFocus(selection)` returns the JSX that should fill the
 * focus panel body for that selection. Each renderer is lazily
 * imported so the focus subsystem doesn't pull every module's
 * detail code into the initial JS bundle.
 *
 * Adding a new module:
 *   1. Implement `MyRenderer` under `renderers/MyRenderer.tsx`.
 *   2. Add a `case` below mapping its kind → component.
 *   3. Update `types.ts` to include the new kind in `FocusKind`.
 */

const GmailMessageRenderer = lazy(() =>
  import("./renderers/GmailMessageRenderer").then((m) => ({
    default: m.GmailMessageRenderer,
  })),
);
const CalendarEventRenderer = lazy(() =>
  import("./renderers/CalendarEventRenderer").then((m) => ({
    default: m.CalendarEventRenderer,
  })),
);
const DriveFileRenderer = lazy(() =>
  import("./renderers/DriveFileRenderer").then((m) => ({
    default: m.DriveFileRenderer,
  })),
);
const JobRenderer = lazy(() =>
  import("./renderers/JobRenderer").then((m) => ({ default: m.JobRenderer })),
);
const BankAccountRenderer = lazy(() =>
  import("./renderers/BankAccountRenderer").then((m) => ({
    default: m.BankAccountRenderer,
  })),
);
const ApprovalRenderer = lazy(() =>
  import("./renderers/ApprovalRenderer").then((m) => ({
    default: m.ApprovalRenderer,
  })),
);

export function renderFocus(selection: FocusSelection) {
  return (
    <Suspense fallback={<FocusFallback />}>
      {pickRenderer(selection)}
    </Suspense>
  );
}

function pickRenderer(selection: FocusSelection) {
  switch (selection.kind) {
    case "gmail-message":
      return <GmailMessageRenderer messageId={selection.id} />;
    case "calendar-event":
      return <CalendarEventRenderer eventId={selection.id} />;
    case "drive-file":
      return <DriveFileRenderer fileId={selection.id} />;
    case "job":
      return <JobRenderer canonicalId={selection.id} job={selection.payload ?? null} />;
    case "bank-account":
      return <BankAccountRenderer accountId={selection.id} account={selection.payload ?? null} />;
    case "approval":
      return <ApprovalRenderer approvalId={selection.id} approval={selection.payload ?? null} />;
  }
}

function FocusFallback() {
  return (
    <div className="focus-loading" role="status">
      Loading…
    </div>
  );
}
