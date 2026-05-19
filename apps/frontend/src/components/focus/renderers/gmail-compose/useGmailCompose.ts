import {
  useCallback,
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
} from "@labz/contracts";

import { api, ApiError, errorMessage } from "../../../../lib/api";
import { speak } from "../../../../lib/voice";
import { useFocus } from "../../context";
import { useInboxRefresh } from "../../../integrations";

/** ADR-0030 §1 — per-message attachment caps. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_TOTAL_BYTES_PER_MESSAGE = 25 * 1024 * 1024;

export type FormState =
  | { kind: "editing" }
  | { kind: "preparing" }
  | { kind: "approving"; approvalId: string }
  | { kind: "sending" }
  | { kind: "saving" }
  | { kind: "sent"; sentAt: string }
  | { kind: "saved"; draftId: string }
  | { kind: "error"; message: string };

export interface AttachmentRow {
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

export interface UseGmailComposeOptions {
  initial?: { to: string; subject: string; body: string };
}

export interface UseGmailComposeResult {
  to: string;
  setTo: (v: string) => void;
  subject: string;
  setSubject: (v: string) => void;
  body: string;
  setBody: (v: string) => void;
  rows: AttachmentRow[];
  formState: FormState;
  attachDisabled: boolean;
  successfulHandles: GmailAttachmentHandle[];
  uploading: boolean;
  totalBytes: number;
  inTransientState: boolean;
  finalised: boolean;
  readOnly: boolean;
  overCapacity: boolean;
  canSubmit: boolean;
  onFilesSelected: (ev: ChangeEvent<HTMLInputElement>) => Promise<void>;
  onRemoveRow: (localId: string) => void;
  onSend: () => void;
  onSave: () => void;
  onDiscard: () => void;
  onClose: () => void;
}

/**
 * Renderer-scoped data hook for `GmailComposeRenderer`.
 *
 * Owns the compose form state, the ADR-0030 §3.1 two-step attachment
 * upload pipeline (upload → handle), and the prepare → approve → send
 * / save-as-draft pipelines. The renderer file is the presentational
 * layer that wires this hook to JSX.
 *
 * Discipline:
 *   - The composer never sends raw bytes alongside the prepare body;
 *     handles always come from the upload endpoint (ADR-0030 §3.1).
 *   - Neither Send nor Save bypasses the approval gate; both route
 *     through `api.approvals.decide(...)` between prepare and execute.
 */
export function useGmailCompose({
  initial,
}: UseGmailComposeOptions = {}): UseGmailComposeResult {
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
                "Attachments aren't enabled on this server (LABZ_GMAIL_ATTACHMENTS_LIVE=false). Send the message without attachments.",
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

  return {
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
    uploading,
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
  };
}

// Lightweight email validation: an `@`, at least one character on
// each side, and a `.` in the domain part. Server re-validates.
export function isValidEmail(s: string): boolean {
  const trimmed = s.trim();
  if (trimmed.length < 3) return false;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return false;
  const domain = trimmed.slice(at + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}
