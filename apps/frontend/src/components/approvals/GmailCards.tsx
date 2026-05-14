import type { ApprovalCardProps } from "./approvalRegistry";
import { BaseApprovalCard } from "./BaseApprovalCard";

/**
 * gmail.draft.create — medium-risk, reversible. Renders the prepared
 * draft (From pinned read-only, To, Subject, full body).
 *
 * Canonical contract: GmailDraftPreparePayload.
 */
export function GmailDraftCreateCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.gmail.draft.create">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <dl className="approval-preview">
        <dt>From</dt>
        <dd>
          <span className="approval-pinned" title="Pinned to the connected Gmail account">
            {p.from}
          </span>
        </dd>
        <dt>To</dt>
        <dd>{p.to}</dd>
        <dt>Subject</dt>
        <dd>{p.subject || <span className="muted">(empty)</span>}</dd>
        <dt>Body ({p.bodyLength} chars)</dt>
        <dd>
          <pre className="approval-body-preview">{p.body}</pre>
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/**
 * gmail.message.modify-labels — medium-risk, reversible. Shows
 * the affected message plus added / removed label sets and the
 * current label ids for context.
 *
 * Canonical contract: GmailLabelModifyPreparePayload. The contract
 * exposes label ids; converting ids → display names is the
 * backend's job (not done in this slice), so the card surfaces the
 * raw ids the operator sees in the prepare payload.
 */
export function GmailLabelModifyCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.gmail.message.modify-labels">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <dl className="approval-preview">
        <dt>Message</dt>
        <dd>
          <strong>{p.subject || <span className="muted">(no subject)</span>}</strong>
          <br />
          <span className="muted">id {p.messageId}</span>
        </dd>
        <dt>Current labels</dt>
        <dd>
          {p.currentLabelIds.length === 0 ? (
            <span className="muted">none</span>
          ) : (
            <ul className="approval-tag-list">
              {p.currentLabelIds.map((l) => (
                <li key={l} className="approval-tag">
                  · {l}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Add labels</dt>
        <dd>
          {p.addLabelIds.length === 0 ? (
            <span className="muted">none</span>
          ) : (
            <ul className="approval-tag-list">
              {p.addLabelIds.map((l) => (
                <li key={l} className="approval-tag approval-tag-add">
                  + {l}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Remove labels</dt>
        <dd>
          {p.removeLabelIds.length === 0 ? (
            <span className="muted">none</span>
          ) : (
            <ul className="approval-tag-list">
              {p.removeLabelIds.map((l) => (
                <li key={l} className="approval-tag approval-tag-remove">
                  − {l}
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/**
 * gmail.message.trash — medium-risk, reversible within Gmail's
 * 30-day trash window. Shows the message preview.
 *
 * Canonical contract: GmailMessageTrashPreparePayload.
 */
export function GmailMessageTrashCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.gmail.message.trash">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <p className="approval-note muted">
        Recoverable from Gmail trash within ~30 days.
      </p>
      <dl className="approval-preview">
        <dt>Subject</dt>
        <dd>{p.subject || <span className="muted">(no subject)</span>}</dd>
        <dt>From</dt>
        <dd>{p.fromAddress}</dd>
        <dt>Received</dt>
        <dd>{p.receivedAt}</dd>
      </dl>
    </BaseApprovalCard>
  );
}

/**
 * gmail.message.delete — HIGH-risk, irreversible, fresh single-use.
 * Distinct visual treatment plus hold-to-confirm.
 *
 * Canonical contract: GmailMessageDeletePreparePayload (extends the
 * Trash payload with a `warning: "permanent-delete"` literal).
 */
export function GmailMessageDeleteCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.gmail.message.delete">) {
  const p = approval.payload;
  const summary = `${p.subject || "(no subject)"} from ${p.fromAddress}`;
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
        This bypasses Gmail trash. The message cannot be recovered.
      </p>
      <dl className="approval-preview">
        <dt>Subject</dt>
        <dd>{p.subject || <span className="muted">(no subject)</span>}</dd>
        <dt>From</dt>
        <dd>{p.fromAddress}</dd>
        <dt>Received</dt>
        <dd>{p.receivedAt}</dd>
      </dl>
    </BaseApprovalCard>
  );
}
