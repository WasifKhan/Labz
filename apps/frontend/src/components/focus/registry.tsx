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
const GmailComposeRenderer = lazy(() =>
  import("./renderers/GmailComposeRenderer").then((m) => ({
    default: m.GmailComposeRenderer,
  })),
);
const CalendarEventRenderer = lazy(() =>
  import("./renderers/CalendarEventRenderer").then((m) => ({
    default: m.CalendarEventRenderer,
  })),
);
const CalendarUpcomingRenderer = lazy(() =>
  import("./renderers/CalendarUpcomingRenderer").then((m) => ({
    default: m.CalendarUpcomingRenderer,
  })),
);
const MemorySearchRenderer = lazy(() =>
  import("./renderers/MemorySearchRenderer").then((m) => ({
    default: m.MemorySearchRenderer,
  })),
);
const DriveFileRenderer = lazy(() =>
  import("./renderers/DriveFileRenderer").then((m) => ({
    default: m.DriveFileRenderer,
  })),
);
const DriveBrowseRenderer = lazy(() =>
  import("./renderers/DriveBrowseRenderer").then((m) => ({
    default: m.DriveBrowseRenderer,
  })),
);
const JobRenderer = lazy(() =>
  import("./renderers/JobRenderer").then((m) => ({ default: m.JobRenderer })),
);
const JobsHistoryRenderer = lazy(() =>
  import("./renderers/JobsHistoryRenderer").then((m) => ({
    default: m.JobsHistoryRenderer,
  })),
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
const ProfileRenderer = lazy(() =>
  import("./renderers/ProfileRenderer").then((m) => ({
    default: m.ProfileRenderer,
  })),
);
const PeopleRenderer = lazy(() =>
  import("./renderers/PeopleRenderer").then((m) => ({
    default: m.PeopleRenderer,
  })),
);
const PhoneRenderer = lazy(() =>
  import("./renderers/PhoneRenderer").then((m) => ({
    default: m.PhoneRenderer,
  })),
);
const HealthRenderer = lazy(() =>
  import("./renderers/HealthRenderer").then((m) => ({
    default: m.HealthRenderer,
  })),
);
const SocialRenderer = lazy(() =>
  import("./renderers/SocialRenderer").then((m) => ({
    default: m.SocialRenderer,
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
    case "gmail-compose":
      return <GmailComposeRenderer initial={selection.initial} />;
    case "calendar-event":
      return <CalendarEventRenderer eventId={selection.id} />;
    case "calendar-upcoming":
      return (
        <CalendarUpcomingRenderer
          events={selection.payload.events}
          limit={selection.payload.limit}
          fetchedAt={selection.payload.fetchedAt}
        />
      );
    case "drive-file":
      return <DriveFileRenderer fileId={selection.id} />;
    case "drive-browse":
      return <DriveBrowseRenderer />;
    case "job":
      return (
        <JobRenderer
          canonicalId={selection.id}
          job={selection.payload ?? null}
          expectApplicationRun={selection.expectApplicationRun === true}
        />
      );
    case "jobs-history":
      return <JobsHistoryRenderer />;
    case "bank-account":
      return <BankAccountRenderer accountId={selection.id} account={selection.payload ?? null} />;
    case "approval":
      return <ApprovalRenderer approvalId={selection.id} approval={selection.payload ?? null} />;
    case "profile":
      return <ProfileRenderer />;
    case "people":
      return <PeopleRenderer />;
    case "phone":
      return <PhoneRenderer />;
    case "health":
      return <HealthRenderer />;
    case "social":
      return (
        <SocialRenderer
          platform={selection.payload?.platform ?? (selection.id as "instagram" | "x" | "youtube")}
        />
      );
    case "memory-search":
      return (
        <MemorySearchRenderer
          query={selection.payload.query}
          scope={selection.payload.scope}
          hits={selection.payload.hits}
        />
      );
  }
}

function FocusFallback() {
  return (
    <div className="focus-loading" role="status">
      Loading…
    </div>
  );
}
