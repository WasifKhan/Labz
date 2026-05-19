import { useCallback, useId, useRef } from "react";

import { formatBytes } from "../../../../lib/util";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_BYTES_PER_MESSAGE,
  isValidEmail,
  useGmailCompose,
  type AttachmentRow,
  type FormState,
} from "./useGmailCompose";

/**
 * Focus renderer for "compose new email."
 *
 * Implements ADR-0030 §3.1 two-step attachment flow:
 *   uploadAttachment(file) → handle → prepareSend({ attachments: [handle.handleId, ...] })
 *     → approval grant → send.
 *
 * The renderer never sends raw bytes alongside the prepare body — the
 * upload endpoint is the only path that mints a handle (ADR-0030 §3.1
 * single-path invariant). The composer additionally never bypasses
 * the approval gate; both Send and Save-as-Draft route through
 * `api.approvals.decide(...)` between prepare and execute.
 *
 * When `LABZ_GMAIL_ATTACHMENTS_LIVE=false`, the upload endpoint returns
 * 403 `attachments_not_authorized`. The renderer surfaces that as an
 * inline error and disables the attach affordance; send-without-
 * attachments continues to work.
 *
 * Data loading, attachment upload, and the prepare → approve → send /
 * save pipelines are owned by `useGmailCompose`; this file is the
 * presentational layer.
 */

export interface GmailComposeRendererProps {
  /**
   * Optional pre-fill from the chat router. The renderer seeds the
   * to / subject / body fields once on first mount; the user can
   * edit any field before sending. The approval gate is unchanged.
   */
  initial?: { to: string; subject: string; body: string };
}

export function GmailComposeRenderer({ initial }: GmailComposeRendererProps = {}) {
  const {
    to,
    setTo,
    subject,
    setSubject,
    body,
    setBody,
    rows,
    formState,
    attachDisabled,
    successfulHandles,
    totalBytes,
    inTransientState,
    finalised,
    readOnly,
    overCapacity,
    canSubmit,
    onFilesSelected,
    onRemoveRow,
    onSend,
    onSave,
    onDiscard,
    onClose,
  } = useGmailCompose({ initial });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentListId = useId();

  const onPickFiles = useCallback(() => {
    if (attachDisabled || readOnly) return;
    fileInputRef.current?.click();
  }, [attachDisabled, readOnly]);

  const status = describeFormStatus(formState);
  const statusTone =
    formState.kind === "sent" || formState.kind === "saved"
      ? "ok"
      : formState.kind === "error"
        ? "err"
        : "muted";

  return (
    <article className="focus-gmail-compose gw-mail" aria-label="Compose new email">
      <header className="gw-mail-head">
        <h2 className="gw-mail-subject">Compose</h2>
      </header>

      <div className="gw-compose-form">
        <label className="gw-compose-field">
          <span className="gw-compose-label">To</span>
          <input
            type="email"
            className="gw-compose-input"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            readOnly={readOnly}
            autoComplete="off"
            inputMode="email"
            aria-invalid={to.length > 0 && !isValidEmail(to)}
            placeholder="recipient@example.com"
          />
        </label>

        <label className="gw-compose-field">
          <span className="gw-compose-label">Subject</span>
          <input
            type="text"
            className="gw-compose-input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            readOnly={readOnly}
          />
        </label>

        <section className="gw-compose-attachments" aria-label="Attachments">
          <div className="gw-compose-attach-head">
            <span className="gw-compose-label">Attachments</span>
            <button
              type="button"
              className="gw-btn gw-btn-ghost gw-btn-sm"
              onClick={onPickFiles}
              disabled={attachDisabled || readOnly}
              aria-controls={attachmentListId}
              aria-disabled={attachDisabled || readOnly}
              title={
                attachDisabled
                  ? "Attachments are disabled on this server."
                  : undefined
              }
            >
              + Attach file
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={onFilesSelected}
              aria-label="Choose files to attach"
            />
          </div>

          <ul
            id={attachmentListId}
            className="gw-compose-attach-list"
            aria-label="Selected attachments"
          >
            {rows.map((r) => (
              <AttachmentListItem
                key={r.localId}
                row={r}
                disabled={readOnly}
                onRemove={() => onRemoveRow(r.localId)}
              />
            ))}
            {rows.length === 0 ? (
              <li className="gw-compose-attach-empty muted">No files attached.</li>
            ) : null}
          </ul>

          <p
            className={
              overCapacity
                ? "gw-compose-attach-totals err"
                : "gw-compose-attach-totals muted"
            }
            role={overCapacity ? "alert" : undefined}
          >
            {formatBytes(totalBytes)} / {formatBytes(MAX_TOTAL_BYTES_PER_MESSAGE)} ·{" "}
            {successfulHandles.length} / {MAX_ATTACHMENTS_PER_MESSAGE}
          </p>
        </section>

        <label className="gw-compose-field gw-compose-field-body">
          <span className="gw-compose-label">Body</span>
          <textarea
            className="gw-compose-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            readOnly={readOnly}
            aria-label="Email body"
            rows={10}
          />
        </label>
      </div>

      {status ? (
        <p
          className={`gw-compose-status ${statusTone}`}
          role="status"
          aria-live="polite"
        >
          {status}
        </p>
      ) : null}

      <footer className="gw-compose-foot">
        {finalised ? (
          <button
            type="button"
            className="gw-btn gw-btn-primary"
            onClick={onClose}
          >
            Close
          </button>
        ) : (
          <>
            <button
              type="button"
              className="gw-btn gw-btn-primary"
              onClick={onSend}
              disabled={!canSubmit}
              aria-busy={
                formState.kind === "preparing" ||
                formState.kind === "approving" ||
                formState.kind === "sending"
              }
            >
              {formState.kind === "preparing"
                ? "Preparing…"
                : formState.kind === "approving"
                  ? "Approving…"
                  : formState.kind === "sending"
                    ? "Sending…"
                    : "Send"}
            </button>
            <button
              type="button"
              className="gw-btn"
              onClick={onSave}
              disabled={!canSubmit}
              aria-busy={formState.kind === "saving"}
            >
              {formState.kind === "saving" ? "Saving…" : "Save as draft"}
            </button>
            <button
              type="button"
              className="gw-btn gw-btn-ghost"
              onClick={onDiscard}
              disabled={inTransientState}
            >
              Discard
            </button>
          </>
        )}
      </footer>
    </article>
  );
}

function AttachmentListItem({
  row,
  disabled,
  onRemove,
}: {
  row: AttachmentRow;
  disabled: boolean;
  onRemove: () => void;
}) {
  const handle = row.handle;
  const displayName = handle ? handle.filename : row.sourceName;
  const size = handle ? handle.size : row.sourceSize;
  return (
    <li className="gw-compose-attach-row">
      <span className="gw-tag">{shortMime(handle?.contentType ?? "")}</span>
      <span className="gw-compose-attach-name" title={displayName}>
        {displayName}
      </span>
      <span className="muted">{formatBytes(size)}</span>
      {handle ? (
        <span className="muted gw-compose-attach-sha">
          sha256:{handle.sha256.slice(0, 12)}
        </span>
      ) : null}
      {row.uploading ? (
        <span className="muted gw-compose-attach-spinner" aria-live="polite">
          Uploading…
        </span>
      ) : null}
      {row.error ? (
        <span className="err gw-compose-attach-err" role="alert">
          {row.error}
        </span>
      ) : null}
      <button
        type="button"
        className="gw-compose-attach-remove"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Remove ${displayName}`}
        title="Remove"
      >
        ✕
      </button>
    </li>
  );
}

function describeFormStatus(state: FormState): string | null {
  switch (state.kind) {
    case "preparing":
      return "Preparing draft and opening approval…";
    case "approving":
      return "Approving send…";
    case "sending":
      return "Sending via Gmail…";
    case "saving":
      return "Saving to Drafts…";
    case "sent":
      return "Sent.";
    case "saved":
      return "Saved to Drafts.";
    case "error":
      return state.message;
    default:
      return null;
  }
}

function shortMime(mime: string): string {
  if (!mime) return "FILE";
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("png")) return "PNG";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "JPG";
  if (mime.includes("gif")) return "GIF";
  if (mime.includes("webp")) return "WEBP";
  if (mime.includes("csv")) return "CSV";
  if (mime.includes("plain")) return "TXT";
  if (mime.includes("spreadsheetml")) return "XLSX";
  if (mime.includes("presentationml")) return "PPTX";
  if (mime.includes("wordprocessingml")) return "DOCX";
  if (mime.includes("image")) return "IMG";
  return "FILE";
}

export const TEST_ONLY = {
  isValidEmail,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_BYTES_PER_MESSAGE,
};
