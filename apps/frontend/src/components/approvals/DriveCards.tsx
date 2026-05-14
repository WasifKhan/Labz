import type {
  DrivePermissionModifyPreparePayload,
} from "@waz/contracts";
import type { ApprovalCardProps } from "./approvalRegistry";
import { BaseApprovalCard } from "./BaseApprovalCard";

/**
 * Drive cards consume the canonical `*PreparePayload` shapes from
 * `@waz/contracts`. GAPs the UI used to lean on but the canonical
 * contracts deliberately do not carry:
 *
 *   - File `fullPath` — the contract surfaces parent ids only.
 *   - File `ownerEmail` — pinned server-side; not in the payload.
 *   - `binary` flag — the contract does not distinguish; the card
 *     just renders whatever `contentPreview` the prepare endpoint
 *     provided.
 *   - Per-principal `internalDomain` flag on permission diffs —
 *     the contract carries a single `linkShareTransition` and the
 *     diff's principal labels; the card no longer paints an
 *     INTERNAL/EXTERNAL pill per row.
 *
 * Cards make do with the canonical fields; nothing is invented.
 */

/* ----- create -------------------------------------------------------- */

export function DriveFileCreateCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.drive.file.create">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <dl className="approval-preview">
        <dt>Name</dt>
        <dd>{p.name}</dd>
        <dt>Parent folder id</dt>
        <dd>
          <code>{p.parentId ?? "(root)"}</code>
        </dd>
        <dt>MIME type</dt>
        <dd>
          <code>{p.mimeType}</code>
        </dd>
        <dt>Size</dt>
        <dd>{formatBytes(p.size)}</dd>
        <dt>Content preview</dt>
        <dd>
          {p.contentPreview ? (
            <pre className="approval-body-preview">{p.contentPreview}</pre>
          ) : (
            <span className="muted">(binary — no text preview)</span>
          )}
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/* ----- update content ------------------------------------------------ */

export function DriveFileUpdateContentCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.drive.file.update-content">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <p className="approval-note muted">
        Recoverable via Drive revision history.
      </p>
      <dl className="approval-preview">
        <dt>Name</dt>
        <dd>{p.name}</dd>
        <dt>File id</dt>
        <dd>
          <code>{p.fileId}</code>
        </dd>
        <dt>MIME type</dt>
        <dd>
          <code>{p.mimeType}</code>
        </dd>
        <dt>New size</dt>
        <dd>
          {formatBytes(p.beforeSize)} → {formatBytes(p.afterSize)}
        </dd>
        <dt>New content</dt>
        <dd>
          {p.contentPreview ? (
            <pre className="approval-body-preview">{p.contentPreview}</pre>
          ) : (
            <span className="muted">(binary — no text preview)</span>
          )}
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/* ----- rename -------------------------------------------------------- */

export function DriveFileRenameCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.drive.file.rename">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <dl className="approval-preview">
        <dt>File id</dt>
        <dd>
          <code>{p.fileId}</code>
        </dd>
        <dt>Rename</dt>
        <dd>
          <span className="approval-diff-before">{p.oldName}</span>
          {" → "}
          <span className="approval-diff-after">{p.newName}</span>
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/* ----- move ---------------------------------------------------------- */

export function DriveFileMoveCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.drive.file.move">) {
  const p = approval.payload;
  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
    >
      <dl className="approval-preview">
        <dt>Name</dt>
        <dd>{p.name}</dd>
        <dt>File id</dt>
        <dd>
          <code>{p.fileId}</code>
        </dd>
        <dt>From parent(s)</dt>
        <dd>
          {p.oldParentIds.length === 0 ? (
            <span className="muted">(none)</span>
          ) : (
            <ul className="approval-tag-list">
              {p.oldParentIds.map((id) => (
                <li key={id} className="approval-tag approval-diff-before">
                  <code>{id}</code>
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>To parent</dt>
        <dd>
          <code className="approval-diff-after">{p.newParentId}</code>
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/* ----- delete (DESTRUCTIVE) ----------------------------------------- */

export function DriveFileDeleteCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.drive.file.delete">) {
  const p = approval.payload;
  const summary = `${p.name} (${formatBytes(p.size)})`;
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
        Drive trash is not a durable recovery surface for files.
      </p>
      {p.ownerNote ? <p className="approval-note muted">{p.ownerNote}</p> : null}
      <dl className="approval-preview">
        <dt>Name</dt>
        <dd>{p.name}</dd>
        <dt>File id</dt>
        <dd>
          <code>{p.fileId}</code>
        </dd>
        <dt>MIME type</dt>
        <dd>
          <code>{p.mimeType}</code>
        </dd>
        <dt>Size</dt>
        <dd>{formatBytes(p.size)}</dd>
        <dt>Parent(s)</dt>
        <dd>
          {p.parentIds.length === 0 ? (
            <span className="muted">(none)</span>
          ) : (
            <ul className="approval-tag-list">
              {p.parentIds.map((id) => (
                <li key={id} className="approval-tag">
                  <code>{id}</code>
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </BaseApprovalCard>
  );
}

/* ----- permission modify (EXTERNAL-SHARING) ------------------------- */

export function DrivePermissionModifyCard({
  approval,
  onGrant,
  onDeny,
  busy,
}: ApprovalCardProps<"google.drive.permission.modify">) {
  const p = approval.payload;
  const summary = buildPermissionSummary(p);
  const transition = p.diff.linkShareTransition;
  const linkShareCreated =
    transition === "enable-discoverable" || transition === "enable-restricted";
  const anyoneAdded = p.diff.added.some((a) => a.type === "anyone");
  const publicGrant = linkShareCreated || anyoneAdded;

  return (
    <BaseApprovalCard
      approval={approval}
      onGrant={onGrant}
      onDeny={onDeny}
      busy={busy}
      variant="external"
      destructionSummary={summary}
    >
      {publicGrant ? (
        <p
          className="approval-warn approval-warn-link-share"
          role="alert"
          data-testid="drive-link-share-warning"
        >
          <strong>Public / link-share access.</strong> Anyone with the
          link can reach this file. This is the strongest sharing
          change in ADR-0009 — review carefully before granting.
        </p>
      ) : null}
      <p className="approval-warn">
        ACL change on <strong>{p.fileName}</strong>. This is the only
        ADR-0009 action that shares data externally.
      </p>
      <dl className="approval-preview">
        <dt>File</dt>
        <dd>{p.fileName}</dd>
        <dt>File id</dt>
        <dd>
          <code>{p.fileId}</code>
        </dd>
      </dl>

      <section className="approval-acl-section">
        <h4>Added principals</h4>
        {p.diff.added.length === 0 ? (
          <p className="muted">none</p>
        ) : (
          <ul className="approval-acl-list">
            {p.diff.added.map((e, i) => (
              <li key={`add-${i}-${e.principal}`}>
                <span className="approval-acl-principal">
                  <span
                    className="approval-acl-action approval-acl-action-add"
                    aria-label="adding principal"
                  >
                    +
                  </span>{" "}
                  <span className="approval-acl-label">{e.principal}</span>{" "}
                  <span className="approval-acl-tag">{e.type.toUpperCase()}</span>{" "}
                  <span className="approval-acl-role">{e.role}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="approval-acl-section">
        <h4>Removed principals</h4>
        {p.diff.removed.length === 0 ? (
          <p className="muted">none</p>
        ) : (
          <ul className="approval-acl-list">
            {p.diff.removed.map((e) => (
              <li key={`rm-${e.permissionId}`}>
                <span className="approval-acl-principal">
                  <span
                    className="approval-acl-action approval-acl-action-remove"
                    aria-label="removing principal"
                  >
                    −
                  </span>{" "}
                  <span className="approval-acl-label">{e.principal}</span>{" "}
                  <span className="approval-acl-role">{e.role}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="approval-acl-section">
        <h4>Role changes</h4>
        {p.diff.roleChanges.length === 0 ? (
          <p className="muted">none</p>
        ) : (
          <ul className="approval-acl-list">
            {p.diff.roleChanges.map((c) => (
              <li key={`role-${c.permissionId}`}>
                <span className="approval-acl-principal">
                  <span
                    className="approval-acl-action approval-acl-action-role"
                    aria-label="changing role for"
                  >
                    ·
                  </span>{" "}
                  <span className="approval-acl-label">{c.principal}</span>{" "}
                  <span className="approval-diff-before">{c.fromRole}</span>
                  {" → "}
                  <span className="approval-diff-after">{c.toRole}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="approval-acl-section approval-link-share">
        <h4>Link sharing</h4>
        <p>
          Transition: <strong>{transition ?? "none"}</strong>
        </p>
        {linkShareCreated ? (
          <p className="approval-warn">
            This approval CREATES a new link-share. Anyone with the
            link will gain access.
          </p>
        ) : null}
      </section>
    </BaseApprovalCard>
  );
}

/* ----- shared helpers ------------------------------------------------- */

function buildPermissionSummary(p: DrivePermissionModifyPreparePayload): string {
  const parts: string[] = [];
  if (p.diff.added.length > 0) parts.push(`+${p.diff.added.length}`);
  if (p.diff.removed.length > 0) parts.push(`-${p.diff.removed.length}`);
  if (p.diff.roleChanges.length > 0) parts.push(`±${p.diff.roleChanges.length} role`);
  if (
    p.diff.linkShareTransition === "enable-discoverable" ||
    p.diff.linkShareTransition === "enable-restricted"
  ) {
    parts.push(`new link (${p.diff.linkShareTransition})`);
  } else if (p.diff.linkShareTransition === "disable") {
    parts.push("disable link");
  }
  return `${p.fileName} · ${parts.join(", ") || "no change"}`;
}

function formatBytes(n: number | null): string {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
