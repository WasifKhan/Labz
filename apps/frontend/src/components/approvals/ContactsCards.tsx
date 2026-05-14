import type { ContactView } from "@waz/contracts";
import type { ApprovalCardProps } from "./approvalRegistry";
import { BaseApprovalCard } from "./BaseApprovalCard";

export function ContactsContactCreateCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.contacts.contact.create">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <ContactBlock contact={p.after} />
    </BaseApprovalCard>
  );
}

export function ContactsContactModifyCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.contacts.contact.modify">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <p className="approval-note muted">
        Diff against current contact record.
      </p>
      <dl className="approval-preview">
        <dt>Display name</dt>
        <dd>
          {diffLine(displayName(p.before), displayName(p.after))}
        </dd>
        <dt>Emails</dt>
        <dd>{diffList(emailValues(p.before), emailValues(p.after))}</dd>
        <dt>Phones</dt>
        <dd>{diffList(phoneValues(p.before), phoneValues(p.after))}</dd>
        <dt>Organization</dt>
        <dd>{diffLine(orgLine(p.before), orgLine(p.after))}</dd>
        <dt>Notes</dt>
        <dd>{diffLine(p.before.notes ?? "", p.after.notes ?? "")}</dd>
      </dl>
    </BaseApprovalCard>
  );
}

export function ContactsContactDeleteCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.contacts.contact.delete">) {
  const p = approval.payload;
  const summary = `${displayName(p.before)} (${emailValues(p.before).join(", ") || "no email"})`;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
      destructive
      destructionSummary={summary}
    >
      <p className="approval-warn">
        Permanent delete of a Contacts record. Not recoverable.
      </p>
      <ContactBlock contact={p.before} />
    </BaseApprovalCard>
  );
}

function ContactBlock({ contact }: { contact: ContactView }) {
  const emails = emailValues(contact);
  const phones = phoneValues(contact);
  const org = orgLine(contact);
  return (
    <dl className="approval-preview">
      <dt>Display name</dt>
      <dd>{displayName(contact)}</dd>
      <dt>Emails</dt>
      <dd>
        {emails.length === 0 ? (
          <span className="muted">none</span>
        ) : (
          emails.join(", ")
        )}
      </dd>
      <dt>Phones</dt>
      <dd>
        {phones.length === 0 ? (
          <span className="muted">none</span>
        ) : (
          phones.join(", ")
        )}
      </dd>
      {org ? (
        <>
          <dt>Organization</dt>
          <dd>{org}</dd>
        </>
      ) : null}
      {contact.notes ? (
        <>
          <dt>Notes</dt>
          <dd>
            <pre className="approval-body-preview">{contact.notes}</pre>
          </dd>
        </>
      ) : null}
    </dl>
  );
}

function displayName(c: ContactView): string {
  const parts = [c.givenName, c.familyName].filter(Boolean);
  return parts.join(" ").trim() || "(unnamed)";
}

function emailValues(c: ContactView): string[] {
  return c.emails.map((e) => e.value);
}

function phoneValues(c: ContactView): string[] {
  return c.phoneNumbers.map((p) => p.value);
}

function orgLine(c: ContactView): string {
  const first = c.organizations[0];
  if (!first) return "";
  const parts: string[] = [];
  if (first.name) parts.push(first.name);
  if (first.title) parts.push(first.title);
  return parts.join(" · ");
}

function diffLine(before: string, after: string) {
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

function diffList(before: string[], after: string[]) {
  const added = after.filter((x) => !before.includes(x));
  const removed = before.filter((x) => !after.includes(x));
  const kept = after.filter((x) => before.includes(x));
  if (added.length === 0 && removed.length === 0) {
    return (
      <span className="muted">
        {kept.length === 0 ? "(none)" : kept.join(", ")}
      </span>
    );
  }
  return (
    <ul className="approval-tag-list">
      {kept.map((x) => (
        <li key={`k-${x}`} className="approval-tag muted">
          · {x}
        </li>
      ))}
      {added.map((x) => (
        <li key={`a-${x}`} className="approval-tag approval-tag-add">
          + {x}
        </li>
      ))}
      {removed.map((x) => (
        <li key={`r-${x}`} className="approval-tag approval-tag-remove">
          − {x}
        </li>
      ))}
    </ul>
  );
}
