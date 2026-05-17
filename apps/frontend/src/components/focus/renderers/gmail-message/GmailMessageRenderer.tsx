import { useEffect, useRef } from "react";

import { formatBytes } from "../../../../lib/util";
import {
  ensureReplySubject,
  useGmailMessage,
  type ReplyState,
} from "./useGmailMessage";

/**
 * Focus renderer for a single Gmail message.
 *
 * Fetches the full detail via /api/google/gmail/message/:id and
 * renders headers, plain-text body, and attachment metadata. The
 * "Draft response" affordance pulls an LLM-backed reply suggestion
 * from /api/google/gmail/draft-suggest (ADR-0011) with a fallback to
 * a conservative deterministic template, then drives the existing
 * ADR-0006 prepare → grant → send pipeline so threading is preserved.
 *
 * Discipline:
 *   - The reply body is never sent without an explicit Send click.
 *   - When the LLM is unconfigured (no `OPENAI_API_KEY`), the panel
 *     still produces a template draft. Drafts always exist; only
 *     quality varies.
 *
 * Data loading, the reply state machine, command-handler registration,
 * and the ADR-0015 active-context descriptor are owned by
 * `useGmailMessage`; this file is the presentational layer.
 */
export function GmailMessageRenderer({ messageId }: { messageId: string }) {
  const {
    state,
    replyState,
    markState,
    onDraft,
    onCancelReply,
    onChangeBody,
    onSend,
    onMarkRead,
  } = useGmailMessage(messageId);

  if (state.state === "loading") {
    return <p className="muted body-msg">Loading message…</p>;
  }
  if (state.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {state.message}
      </p>
    );
  }
  const m = state.value;
  const effectiveUnread = m.unread && !markState.done;
  return (
    <article className="focus-gmail gw-mail">
      <header className="gw-mail-head">
        <h2 className="gw-mail-subject">{m.subject || "(no subject)"}</h2>
        {markState.error ? (
          <p className="gw-mail-meta err" role="alert">
            {markState.error}
          </p>
        ) : null}
        <p className="gw-mail-meta">
          <strong>{m.from.name || m.from.address || "(unknown)"}</strong>
          {m.from.address ? ` <${m.from.address}>` : ""}
          {" · "}
          {new Date(m.receivedAt).toLocaleString()}
        </p>
        {m.to.length > 0 ? (
          <p className="gw-mail-meta gw-mail-recipients">
            <span className="muted">To:</span>{" "}
            {m.to.map((r) => r.address || r.name).join(", ")}
          </p>
        ) : null}
        {m.cc.length > 0 ? (
          <p className="gw-mail-meta gw-mail-recipients">
            <span className="muted">Cc:</span>{" "}
            {m.cc.map((r) => r.address || r.name).join(", ")}
          </p>
        ) : null}
        {m.threadMessageCount > 1 ? (
          <p className="gw-mail-meta muted">
            Thread: {m.threadMessageCount} messages
          </p>
        ) : null}
        {m.attachments.length > 0 ? (
          <ul className="gw-mail-attachments" aria-label="Attachments">
            {m.attachments.map((a) => (
              <li key={a.attachmentId} className="gw-mail-attachment">
                <span className="gw-tag">{shortMime(a.mimeType)}</span>
                <span className="gw-mail-attachment-name">{a.filename}</span>
                {a.size ? (
                  <span className="muted">{formatBytes(a.size)}</span>
                ) : null}
                <span className="gw-mail-attachment-actions">
                  <a
                    className="gw-btn gw-btn-ghost gw-btn-sm"
                    href={attachmentUrl(m.id, a.attachmentId, "inline")}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`View ${a.filename}`}
                  >
                    View
                  </a>
                  <a
                    className="gw-btn gw-btn-ghost gw-btn-sm"
                    href={attachmentUrl(m.id, a.attachmentId, "download")}
                    download={a.filename}
                    aria-label={`Download ${a.filename}`}
                  >
                    Download
                  </a>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </header>

      <pre className="gw-mail-body">
        {m.bodyText || m.snippet || "(no plain-text body)"}
      </pre>

      <footer className="gw-mail-foot">
        {replyState.kind === "hidden" ? (
          <>
            <button type="button" className="gw-btn gw-btn-primary" onClick={onDraft}>
              Draft response
            </button>
            {effectiveUnread ? (
              <button
                type="button"
                className="gw-btn gw-btn-ghost gw-mail-mark-read"
                onClick={onMarkRead}
                disabled={markState.pending}
                aria-busy={markState.pending}
              >
                {markState.pending ? "Marking…" : "Mark as read"}
              </button>
            ) : null}
          </>
        ) : null}
        {replyState.kind === "drafting" ? (
          <span className="muted gw-mail-status">Drafting reply…</span>
        ) : null}
      </footer>

      {replyState.kind !== "hidden" && replyState.kind !== "drafting" ? (
        <ReplyPanel
          state={replyState}
          recipientAddress={m.from.address}
          subject={ensureReplySubject(m.subject)}
          inThread={Boolean(m.messageIdHeader)}
          onCancel={onCancelReply}
          onChangeBody={onChangeBody}
          onSend={onSend}
        />
      ) : null}
    </article>
  );
}

// ---------- Reply panel ---------------------------------------------------

function ReplyPanel({
  state,
  recipientAddress,
  subject,
  inThread,
  onCancel,
  onChangeBody,
  onSend,
}: {
  state: Exclude<ReplyState, { kind: "hidden" } | { kind: "drafting" }>;
  recipientAddress: string;
  subject: string;
  inThread: boolean;
  onCancel: () => void;
  onChangeBody: (b: string) => void;
  onSend: () => void;
}) {
  const isEditing = state.kind === "editing";
  const body =
    state.kind === "editing"
      ? state.body
      : state.kind === "preparing"
        ? state.body
        : state.kind === "approving" || state.kind === "sending"
          ? state.draft.body
          : state.kind === "sent" || state.kind === "failed"
            ? state.draft.body
            : "";
  const status = describeReplyStatus(state);
  const finalised = state.kind === "sent" || state.kind === "failed";
  const disabled =
    state.kind === "preparing" ||
    state.kind === "approving" ||
    state.kind === "sending" ||
    finalised ||
    state.kind === "error";

  const draftRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = draftRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 480)}px`;
  }, [body, state.kind]);

  return (
    <section className="gw-reply" aria-label="Draft response">
      <header className="gw-reply-head">
        <h4>Reply</h4>
        <button
          type="button"
          className="gw-btn gw-btn-ghost"
          onClick={onCancel}
          disabled={
            state.kind === "sending" ||
            state.kind === "approving" ||
            state.kind === "preparing"
          }
        >
          {finalised ? "Close" : "Discard"}
        </button>
      </header>

      <dl className="gw-reply-meta">
        <dt>To</dt>
        <dd>{recipientAddress || <span className="error">unknown</span>}</dd>
        <dt>Subject</dt>
        <dd>{subject}</dd>
        <dt>Thread</dt>
        <dd className="muted">
          {inThread
            ? "Will attach to original thread"
            : "Original has no Message-Id; sending as a new message."}
        </dd>
      </dl>

      <textarea
        ref={draftRef}
        className="gw-reply-body"
        value={body}
        onChange={(e) => onChangeBody(e.target.value)}
        readOnly={!isEditing || disabled}
        aria-label="Reply body"
      />

      {status ? (
        <p
          className={
            state.kind === "sent"
              ? "gw-reply-status ok"
              : state.kind === "failed" || state.kind === "error"
                ? "gw-reply-status err"
                : "gw-reply-status muted"
          }
          role="status"
        >
          {status}
        </p>
      ) : null}

      <footer className="gw-reply-foot">
        <button
          type="button"
          className="gw-btn gw-btn-primary"
          onClick={onSend}
          disabled={!isEditing || !body.trim() || !recipientAddress || disabled}
        >
          {state.kind === "preparing"
            ? "Preparing…"
            : state.kind === "approving"
              ? "Approving…"
              : state.kind === "sending"
                ? "Sending…"
                : state.kind === "sent"
                  ? "Sent"
                  : "Send"}
        </button>
      </footer>
    </section>
  );
}

function describeReplyStatus(state: ReplyState): string | null {
  switch (state.kind) {
    case "preparing":
      return "Preparing draft and opening approval…";
    case "approving":
      return "Approving send…";
    case "sending":
      return "Sending via Gmail…";
    case "sent":
      return state.reason || "Sent.";
    case "failed":
      return `Send failed: ${state.reason}`;
    case "error":
      return state.message;
    default:
      return null;
  }
}

// ---------- Helpers -------------------------------------------------------

function attachmentUrl(
  messageId: string,
  attachmentId: string,
  disposition: "inline" | "download",
): string {
  return (
    `/api/google/gmail/message/${encodeURIComponent(messageId)}` +
    `/attachment/${encodeURIComponent(attachmentId)}` +
    `?disposition=${disposition}`
  );
}

function shortMime(mime: string): string {
  if (!mime) return "FILE";
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("image")) return "IMG";
  if (mime.includes("spreadsheet")) return "XLS";
  if (mime.includes("presentation")) return "PPT";
  if (mime.includes("document")) return "DOC";
  if (mime.includes("zip")) return "ZIP";
  return "FILE";
}
