import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import type {
  GmailAttachmentHandle,
  GmailPrepareSendResponse,
  GmailSendResponse,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
} from "@waz/contracts";

import { api, ApiError, errorMessage } from "../../../lib/api";
import { formatBytes } from "../../../lib/mime";
import { speak } from "../../../lib/voice";
import { useFocus } from "../context";
import { useInboxRefresh } from "../../GoogleWorkspace";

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
 * When `WAZ_GMAIL_ATTACHMENTS_LIVE=false`, the upload endpoint returns
 * 403 `attachments_not_authorized`. The renderer surfaces that as an
 * inline error and disables the attach affordance; send-without-
 * attachments continues to work.
 */

/** ADR-0030 §1 — per-message attachment caps. */
const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const MAX_TOTAL_BYTES_PER_MESSAGE = 25 * 1024 * 1024;

type FormState =
  | { kind: "editing" }
  | { kind: "preparing" }
  | { kind: "approving"; approvalId: string }
  | { kind: "sending" }
  | { kind: "saving" }
  | { kind: "sent"; sentAt: string }
  | { kind: "saved"; draftId: string }
  | { kind: "error"; message: string };

interface AttachmentRow {
  /** Local-only id so React can key the row before the upload settles. */
  localId: string;
  /** Source filename, surfaced while in-flight. The handle's sanitized
   *  filename replaces this once the upload completes. */
  sourceName: string;
  /** Bytes on disk, used for the pre-flight cap check. */
  sourceSize: number;
  /** Resolved handle when the upload succeeded. */
  handle: GmailAttachmentHandle | null;
  /** True while the upload is in flight. */
  uploading: boolean;
  /** Per-row error (cap exceeded, MIME blocked, upload failed). */
  error: string | null;
}

export interface GmailComposeRendererProps {
  /**
   * Optional pre-fill from the chat router. The renderer seeds the
   * to / subject / body fields once on first mount; the user can
   * edit any field before sending. The approval gate is unchanged.
   */
  initial?: { to: string; subject: string; body: string };
}

export function GmailComposeRenderer({ initial }: GmailComposeRendererProps = {}) {
  const { clearFocus } = useFocus();
  const { requestRefresh } = useInboxRefresh();

  const [to, setTo] = useState(initial?.to ?? "");
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [rows, setRows] = useState<AttachmentRow[]>([]);
  const [formState, setFormState] = useState<FormState>({ kind: "editing" });
  // Once the server tells us attachments aren't authorised, hide the
  // attach button until the renderer is re-mounted. The user can still
  // send without attachments.
  const [attachDisabled, setAttachDisabled] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentListId = useId();
  const localIdSeq = useRef(0);

  const successfulHandles = useMemo(
    () =>
      rows
        .map((r) => r.handle)
        .filter((h): h is GmailAttachmentHandle => Boolean(h)),
    [rows],
  );
  const uploading = useMemo(() => rows.some((r) => r.uploading), [rows]);
  const totalBytes = useMemo(
    () => successfulHandles.reduce((acc, h) => acc + h.size, 0),
    [successfulHandles],
  );

  const inTransientState =
    formState.kind === "preparing" ||
    formState.kind === "approving" ||
    formState.kind === "sending" ||
    formState.kind === "saving";
  const finalised = formState.kind === "sent" || formState.kind === "saved";
  const readOnly = inTransientState || finalised;

  const overCapacity =
    successfulHandles.length > MAX_ATTACHMENTS_PER_MESSAGE ||
    totalBytes > MAX_TOTAL_BYTES_PER_MESSAGE;

  const canSubmit =
    !readOnly &&
    !uploading &&
    !overCapacity &&
    isValidEmail(to) &&
    body.trim().length > 0;

  const onPickFiles = useCallback(() => {
    if (attachDisabled || readOnly) return;
    fileInputRef.current?.click();
  }, [attachDisabled, readOnly]);

  const onFilesSelected = useCallback(
    async (ev: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(ev.target.files ?? []);
      // Always reset so picking the same file again still fires onChange.
      ev.target.value = "";
      if (files.length === 0) return;

      // Pre-flight: enforce the count cap locally so an obvious
      // over-cap selection doesn't burn upload quota. The server
      // re-enforces unconditionally.
      const currentAccepted = rows.filter(
        (r) => r.uploading || r.handle,
      ).length;
      const accepted: File[] = [];
      const rejected: { file: File; reason: string }[] = [];
      for (const f of files) {
        if (currentAccepted + accepted.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
          rejected.push({
            file: f,
            reason: `Cap reached: at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments per message (ADR-0030 §1).`,
          });
          continue;
        }
        accepted.push(f);
      }

      const newRows: AttachmentRow[] = [
        ...accepted.map<AttachmentRow>((f) => ({
          localId: `att-${++localIdSeq.current}`,
          sourceName: f.name,
          sourceSize: f.size,
          handle: null,
          uploading: true,
          error: null,
        })),
        ...rejected.map<AttachmentRow>(({ file, reason }) => ({
          localId: `att-${++localIdSeq.current}`,
          sourceName: file.name,
          sourceSize: file.size,
          handle: null,
          uploading: false,
          error: reason,
        })),
      ];
      setRows((prev) => [...prev, ...newRows]);

      for (let i = 0; i < accepted.length; i += 1) {
        const file = accepted[i]!;
        const row = newRows[i]!;
        // The rejected rows live at the tail; only the accepted
        // prefix is actually uploaded.
        if (row.error) continue;
        try {
          const handle = await api.google.uploadAttachment(file);
          setRows((prev) =>
            prev.map((r) =>
              r.localId === row.localId
                ? { ...r, uploading: false, handle, error: null }
                : r,
            ),
          );
        } catch (e) {
          const { message, code } = errorMessage(e);
          const status = e instanceof ApiError ? e.status : undefined;
          const envGated =
            status === 403 ||
            code === "forbidden" ||
            code === "attachments_not_authorized" ||
            /attachments_not_authorized/i.test(message);
          if (envGated) {
            setAttachDisabled(true);
            setFormState({
              kind: "error",
              message:
                "Attachments aren't enabled on this server (WAZ_GMAIL_ATTACHMENTS_LIVE=false). Send the message without attachments.",
            });
          }
          setRows((prev) =>
            prev.map((r) =>
              r.localId === row.localId
                ? { ...r, uploading: false, handle: null, error: message }
                : r,
            ),
          );
        }
      }
    },
    [rows],
  );

  const onRemoveRow = useCallback((localId: string) => {
    setRows((prev) => prev.filter((r) => r.localId !== localId));
  }, []);

  const drivePipeline = useCallback(
    async (mode: "send" | "save") => {
      if (!canSubmit) return;
      const handleIds = successfulHandles.map((h) => h.handleId);
      const text = body;
      try {
        setFormState({ kind: "preparing" });
        if (mode === "send") {
          const prepared: GmailPrepareSendResponse =
            await api.google.prepareSend({
              to,
              subject,
              text,
              ...(handleIds.length > 0 ? { attachments: handleIds } : {}),
            });
          const draft = prepared.draft;
          if (!draft.approvalId) {
            setFormState({
              kind: "error",
              message: "Prepared draft missing approval id.",
            });
            return;
          }
          setFormState({ kind: "approving", approvalId: draft.approvalId });
          await api.approvals.decide(draft.approvalId, {
            decision: "grant",
            reason: "Approved from Gmail compose renderer",
          });
          setFormState({ kind: "sending" });
          const sendResult: GmailSendResponse = await api.google.send({
            draftId: draft.id,
            approvalId: draft.approvalId,
          });
          if (!sendResult.sent) {
            setFormState({
              kind: "error",
              message: sendResult.reason || "Send failed.",
            });
            speak("That failed.");
            return;
          }
          setFormState({ kind: "sent", sentAt: new Date().toISOString() });
          requestRefresh();
          speak("Email sent.");
          return;
        }
        // mode === "save"
        const prepared: GmailDraftPrepareResponse =
          await api.google.prepareDraftCreate({
            to,
            subject,
            text,
            ...(handleIds.length > 0 ? { attachments: handleIds } : {}),
          });
        const approvalId = prepared.prepare.approvalId;
        const prepareId = prepared.prepare.prepareId;
        if (!approvalId || !prepareId) {
          setFormState({
            kind: "error",
            message: "Prepared draft missing approval id.",
          });
          return;
        }
        setFormState({ kind: "approving", approvalId });
        await api.approvals.decide(approvalId, {
          decision: "grant",
          reason: "Approved from Gmail compose renderer (draft save)",
        });
        setFormState({ kind: "saving" });
        const executed: GmailDraftExecuteResponse =
          await api.google.executeDraftCreate({ prepareId, approvalId });
        if (!executed.executed || !executed.result) {
          setFormState({
            kind: "error",
            message: executed.reason || "Draft save failed.",
          });
          speak("That failed.");
          return;
        }
        setFormState({
          kind: "saved",
          draftId: executed.result.draftId,
        });
        speak("Draft saved.");
      } catch (e) {
        setFormState({ kind: "error", message: errorMessage(e).message });
        speak("That failed.");
      }
    },
    [
      canSubmit,
      successfulHandles,
      body,
      to,
      subject,
      requestRefresh,
    ],
  );

  const onSend = useCallback(() => {
    void drivePipeline("send");
  }, [drivePipeline]);

  const onSave = useCallback(() => {
    void drivePipeline("save");
  }, [drivePipeline]);

  const onDiscard = useCallback(() => {
    clearFocus();
  }, [clearFocus]);

  const onClose = useCallback(() => {
    clearFocus();
  }, [clearFocus]);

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

// Lightweight email validation: an `@`, at least one character on
// each side, and a `.` in the domain part. Server re-validates.
function isValidEmail(s: string): boolean {
  const trimmed = s.trim();
  if (trimmed.length < 3) return false;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return false;
  const domain = trimmed.slice(at + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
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
