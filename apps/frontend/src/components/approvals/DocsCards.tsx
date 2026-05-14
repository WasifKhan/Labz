import type { ApprovalCardProps } from "./approvalRegistry";
import { BaseApprovalCard } from "./BaseApprovalCard";

/**
 * docs.document.modify — medium-risk, reversible via revision
 * history.
 *
 * Canonical contract: DocsDocumentModifyPreparePayload. The
 * contract intentionally renders the change as a pre-built
 * `structuralChangeSummary` string + a `requestCount` + a
 * `beforeContentHash`. Per ADR-0009 §6, the diff TEXT is never
 * persisted; the contract surfaces only the structural summary
 * the audit log already records. The card mirrors that — it does
 * not show per-paragraph diff regions.
 *
 * GAP: the local stub used to render a `regions[]` preview the
 * canonical contract does not carry. We surface the structural
 * summary instead.
 */
export function DocsDocumentModifyCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.docs.document.modify">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <p className="approval-note muted">
        Recoverable via Doc revision history. The audit log records
        the structural summary and a content hash only.
      </p>
      <dl className="approval-preview">
        <dt>Document</dt>
        <dd>{p.title}</dd>
        <dt>Document id</dt>
        <dd>
          <code>{p.documentId}</code>
        </dd>
        <dt>Structural change summary</dt>
        <dd>{p.structuralChangeSummary}</dd>
        <dt>Requests being approved</dt>
        <dd>{p.requestCount}</dd>
        <dt>Before content hash</dt>
        <dd>
          <code>{p.beforeContentHash}</code>
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}
