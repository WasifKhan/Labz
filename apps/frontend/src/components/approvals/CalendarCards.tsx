import type {
  CalendarEventTimeInput,
  CalendarEventView,
} from "@waz/contracts";
import type { ApprovalCardProps } from "./approvalRegistry";
import { BaseApprovalCard } from "./BaseApprovalCard";

/**
 * calendar.event.create — medium-risk, reversible. The canonical
 * prepare payload always carries `before: null` on create; the card
 * shows only the `after` view plus the attendee-tier indicator
 * derived from the contract's `hasExternalAttendees` flag and the
 * `attendees` array (which carries `self: true` for Wasif).
 *
 * Canonical contract: CalendarEventPreparePayload.
 */
export function CalendarEventCreateCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.calendar.event.create">) {
  const p = approval.payload;
  const after = p.after;
  const externalCount = countExternal(after.attendees);
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      {p.cancellationWarning ? (
        <p className="approval-warn">{p.cancellationWarning}</p>
      ) : null}
      <dl className="approval-preview">
        <dt>Title</dt>
        <dd>{after.summary}</dd>
        <dt>When</dt>
        <dd>{formatWindow(after.start, after.end)}</dd>
        {after.location ? (
          <>
            <dt>Location</dt>
            <dd>{after.location}</dd>
          </>
        ) : null}
        {after.description ? (
          <>
            <dt>Description</dt>
            <dd>
              <pre className="approval-body-preview">{after.description}</pre>
            </dd>
          </>
        ) : null}
        <dt>Attendees</dt>
        <dd>
          <AttendeeTierIndicator
            riskTier={p.riskTier}
            externalCount={externalCount}
            total={after.attendees.length}
            hasExternalAttendees={p.hasExternalAttendees}
          />
          <AttendeeList attendees={after.attendees} />
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/**
 * calendar.event.modify — medium OR high-risk per ADR-0009 §2.
 * `riskTier === "shared"` is the high-tier signal (any non-Wasif
 * attendee involved before or after); the destructive treatment
 * tracks that.
 *
 * Canonical contract: CalendarEventPreparePayload (with `before`
 * populated on modify).
 */
export function CalendarEventModifyCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.calendar.event.modify">) {
  const p = approval.payload;
  const before = p.before;
  const after = p.after;
  const externalBefore = before ? countExternal(before.attendees) : 0;
  const externalAfter = countExternal(after.attendees);
  const externalMax = Math.max(externalBefore, externalAfter);
  const useHighTier = p.riskTier === "shared";

  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
      destructive={useHighTier}
      destructionSummary={
        useHighTier
          ? `Edit visible to ${externalMax} non-Wasif attendee(s)`
          : undefined
      }
    >
      {useHighTier ? (
        <p className="approval-warn">
          External invitees will see this edit. Calendar may dispatch
          a notification.
        </p>
      ) : null}
      {p.cancellationWarning ? (
        <p className="approval-warn">{p.cancellationWarning}</p>
      ) : null}
      <p className="approval-note muted">{p.structuralChangeSummary}</p>
      <dl className="approval-preview">
        <dt>Title</dt>
        <dd>
          {before ? (
            <DiffLine before={before.summary} after={after.summary} />
          ) : (
            after.summary
          )}
        </dd>
        <dt>When</dt>
        <dd>
          {before ? (
            <DiffLine
              before={formatWindow(before.start, before.end)}
              after={formatWindow(after.start, after.end)}
            />
          ) : (
            formatWindow(after.start, after.end)
          )}
        </dd>
        <dt>Location</dt>
        <dd>
          {before ? (
            <DiffLine
              before={before.location ?? ""}
              after={after.location ?? ""}
            />
          ) : (
            after.location ?? ""
          )}
        </dd>
        <dt>Description</dt>
        <dd>
          {before ? (
            <DiffLine
              before={before.description ?? ""}
              after={after.description ?? ""}
            />
          ) : (
            after.description ?? ""
          )}
        </dd>
        <dt>Attendees</dt>
        <dd>
          <AttendeeTierIndicator
            riskTier={p.riskTier}
            externalCount={externalMax}
            total={Math.max(
              before?.attendees.length ?? 0,
              after.attendees.length,
            )}
            hasExternalAttendees={p.hasExternalAttendees}
          />
          <details>
            <summary>{after.attendees.length} attendee(s) after</summary>
            <AttendeeList attendees={after.attendees} />
          </details>
          {before ? (
            <details>
              <summary>{before.attendees.length} attendee(s) before</summary>
              <AttendeeList attendees={before.attendees} />
            </details>
          ) : null}
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/**
 * calendar.event.modify.shared — same canonical payload as the
 * self-only modify, but the backend has already escalated the action
 * class to mark "non-Wasif attendee is involved". The card body is
 * identical (it keys off `p.riskTier === "shared"` for high-tier
 * treatment), so this is a typed alias rather than a fork.
 */
export function CalendarEventModifySharedCard(
  props: ApprovalCardProps<"google.calendar.event.modify.shared">,
) {
  // The two action classes resolve to the same canonical payload
  // shape; the cast widens the generic for the shared body.
  return (
    <CalendarEventModifyCard
      {...(props as unknown as ApprovalCardProps<"google.calendar.event.modify">)}
    />
  );
}

/**
 * calendar.event.delete — HIGH-risk, irreversible. Distinct visual
 * treatment + hold-to-confirm + cancellation-notice indicator.
 *
 * Canonical contract: CalendarEventDeletePreparePayload.
 */
export function CalendarEventDeleteCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.calendar.event.delete">) {
  const p = approval.payload;
  const before = p.before;
  const externalCount = countExternal(before.attendees);
  const summary = `${before.summary} (${formatWindow(before.start, before.end)})`;

  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
      destructive
      destructionSummary={summary}
    >
      <p className="approval-warn">{p.cancellationWarning}</p>
      <dl className="approval-preview">
        <dt>Title</dt>
        <dd>{before.summary}</dd>
        <dt>When</dt>
        <dd>{formatWindow(before.start, before.end)}</dd>
        {before.location ? (
          <>
            <dt>Location</dt>
            <dd>{before.location}</dd>
          </>
        ) : null}
        <dt>Attendees</dt>
        <dd>
          <AttendeeTierIndicator
            riskTier={p.hasExternalAttendees ? "shared" : "self-only"}
            externalCount={externalCount}
            total={before.attendees.length}
            hasExternalAttendees={p.hasExternalAttendees}
          />
          <AttendeeList attendees={before.attendees} />
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/* ----- shared helpers ------------------------------------------------- */

type Attendee = CalendarEventView["attendees"][number];

function AttendeeTierIndicator({
  riskTier,
  externalCount,
  total,
  hasExternalAttendees,
}: {
  riskTier: "self-only" | "shared";
  externalCount: number;
  total: number;
  hasExternalAttendees: boolean;
}) {
  if (total === 0) {
    return (
      <p className="approval-tier-indicator muted">
        No attendees beyond Wasif.
      </p>
    );
  }
  if (!hasExternalAttendees && riskTier === "self-only") {
    return (
      <p className="approval-tier-indicator">
        <span className="approval-tier-self">Self-only</span> · medium-risk tier.
      </p>
    );
  }
  return (
    <p className="approval-tier-indicator approval-tier-external">
      <strong>
        Involves {externalCount} non-Wasif attendee
        {externalCount === 1 ? "" : "s"}
      </strong>{" "}
      — high-risk tier per ADR-0009 §2.
    </p>
  );
}

function AttendeeList({ attendees }: { attendees: Attendee[] }) {
  if (attendees.length === 0) return <span className="muted">none</span>;
  return (
    <ul className="approval-attendee-list">
      {attendees.map((a, i) => (
        <li
          key={`${a.displayName}-${i}`}
          className={`approval-attendee${a.self ? " approval-attendee-self" : " approval-attendee-external"}`}
        >
          <span className="approval-attendee-name">{a.displayName}</span>
          {a.self ? (
            <span className="approval-attendee-tag">SELF</span>
          ) : (
            <span className="approval-attendee-tag approval-attendee-tag-ext">
              EXTERNAL
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function countExternal(attendees: Attendee[]): number {
  return attendees.filter((a) => !a.self).length;
}

function formatTime(t: CalendarEventTimeInput): string {
  if (t.date) return `All day · ${t.date}`;
  if (!t.dateTime) return "";
  const d = new Date(t.dateTime);
  if (!Number.isFinite(d.getTime())) return t.dateTime;
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatWindow(
  start: CalendarEventTimeInput,
  end: CalendarEventTimeInput,
): string {
  const allDay = Boolean(start.date && end.date);
  if (allDay) return `All day · ${start.date} – ${end.date}`;
  const s = formatTime(start);
  const e = formatTime(end);
  return e ? `${s} – ${e}` : s;
}

function DiffLine({ before, after }: { before: string; after: string }) {
  if (before === after) {
    return <span className="muted">{before || "(empty)"}</span>;
  }
  return (
    <>
      <span className="approval-diff-before">{before || "(empty)"}</span>
      {" → "}
      <span className="approval-diff-after">{after || "(empty)"}</span>
    </>
  );
}
