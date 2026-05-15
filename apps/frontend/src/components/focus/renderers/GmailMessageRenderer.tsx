import { useCallback, useEffect, useRef, useState } from "react";
import type {
  GmailMessageDetail,
  GmailPrepareSendResponse,
  GmailSendDraft,
  GmailSendResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { speak } from "../../../lib/voice";
import { useCommand, type ActiveContextDescriptor } from "../../command/context";
import { useInboxRefresh } from "../../GoogleWorkspace";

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
 */
export function GmailMessageRenderer({ messageId }: { messageId: string }) {
  const [state, setState] = useState<Loadable<GmailMessageDetail>>({
    state: "loading",
  });
  const [replyState, setReplyState] = useState<ReplyState>({ kind: "hidden" });
  // Mark-as-read affordance state. `pending` shows the in-flight chip
  // on the header action; `done` flips the visual unread state in the
  // detail view; `error` surfaces an inline failure message.
  const [markState, setMarkState] = useState<{
    pending: boolean;
    done: boolean;
    error: string | null;
  }>({ pending: false, done: false, error: null });
  const { registerHandlers, registerActiveContext } = useCommand();
  const { requestRefresh } = useInboxRefresh();
  // Refs let the active-context getter read CURRENT state without
  // re-registering on every keystroke. The getter is called at
  // command time, not at render time, so refs are exactly right.
  const stateRef = useRef(state);
  const replyStateRef = useRef(replyState);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    replyStateRef.current = replyState;
  }, [replyState]);

  useEffect(() => {
    let cancelled = false;
    setState({ state: "loading" });
    setReplyState({ kind: "hidden" });
    setMarkState({ pending: false, done: false, error: null });
    void api.google
      .gmailMessage(messageId)
      .then((res) => {
        if (cancelled) return;
        if (res.state === "connected") {
          setState({ state: "ok", value: res.message });
        } else {
          setState({ state: "error", message: res.reason });
        }
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [messageId]);

  const onMarkRead = useCallback(async () => {
    setMarkState({ pending: true, done: false, error: null });
    try {
      const res = await api.google.gmailMarkRead(messageId);
      if (res.state !== "connected" || res.stillUnread) {
        setMarkState({
          pending: false,
          done: false,
          error: res.reason,
        });
        return;
      }
      setMarkState({ pending: false, done: true, error: null });
      // Bump the shared inbox key so the rail Unread tab drops the row.
      requestRefresh();
    } catch (e) {
      setMarkState({
        pending: false,
        done: false,
        error: errorMessage(e).message,
      });
    }
  }, [messageId, requestRefresh]);

  const message = state.state === "ok" ? state.value : null;

  const onDraft = useCallback(() => {
    if (!message) return;
    const fallback = () => buildReplyTemplate(message);
    setReplyState({ kind: "drafting" });
    void api.google
      .suggestDraft({ messageId: message.id })
      .then((res) => {
        const body = res.body.trim().length > 0 ? res.body : fallback();
        setReplyState({ kind: "editing", body });
        speak("Draft created.");
      })
      .catch(() => {
        setReplyState({ kind: "editing", body: fallback() });
        speak("Draft created.");
      });
  }, [message]);

  const onCancelReply = useCallback(() => {
    setReplyState({ kind: "hidden" });
  }, []);

  const onChangeBody = useCallback((body: string) => {
    setReplyState({ kind: "editing", body });
  }, []);

  /**
   * ADR-0015 active-widget modification.
   *
   * Drives the LLM-backed draft pipeline in modify-mode: ships the
   * current draft body + user hint to `/api/google/gmail/draft-suggest`
   * and replaces the visible draft body with the response. If no
   * draft is open yet, kick the standard draft path with the user's
   * text as the steering hint instead — the user said something
   * draft-shaped to a message that doesn't have a draft, the right
   * answer is to start one.
   */
  const onModifyDraft = useCallback(
    async (hint: string) => {
      const current = stateRef.current;
      if (current.state !== "ok") return;
      const message = current.value;
      const reply = replyStateRef.current;

      // No draft yet → produce one with this text as the steering hint.
      if (reply.kind === "hidden") {
        setReplyState({ kind: "drafting" });
        try {
          const res = await api.google.suggestDraft({
            messageId: message.id,
            userHint: hint,
          });
          const body =
            res.body.trim().length > 0 ? res.body : buildReplyTemplate(message);
          setReplyState({ kind: "editing", body });
          speak("Draft created.");
        } catch (e) {
          setReplyState({
            kind: "editing",
            body: buildReplyTemplate(message),
          });
          // Surface the error briefly via the header reply line by
          // re-throwing — WazHeader catches and renders it.
          throw e;
        }
        return;
      }

      // Modify-mode requires an editable body. If the reply is in a
      // transient send-state (preparing / approving / sending), tell
      // the orchestrator we cannot revise mid-send.
      if (reply.kind !== "editing") {
        throw new Error(
          reply.kind === "sent"
            ? "This draft has already been sent."
            : "Draft is in flight — wait for it to settle before revising.",
        );
      }
      const previousBody = reply.body;
      setReplyState({ kind: "drafting" });
      try {
        const res = await api.google.suggestDraft({
          messageId: message.id,
          userHint: hint,
          currentDraft: previousBody,
        });
        const next = res.body.trim();
        if (!next) {
          // Empty response — keep the previous body, surface the error.
          setReplyState({ kind: "editing", body: previousBody });
          throw new Error("Waz couldn't produce a revised draft.");
        }
        setReplyState({ kind: "editing", body: next });
        speak("Draft updated.");
      } catch (e) {
        setReplyState({ kind: "editing", body: previousBody });
        throw e;
      }
    },
    [],
  );

  const onSend = useCallback(async () => {
    if (!message) return;
    if (replyState.kind !== "editing") return;
    const text = replyState.body.trim();
    if (!text) {
      setReplyState({ kind: "error", message: "Reply body is empty." });
      return;
    }
    const replyAddress = message.from.address;
    if (!replyAddress) {
      setReplyState({
        kind: "error",
        message: "Original message has no parseable sender address.",
      });
      return;
    }
    setReplyState({ kind: "preparing", body: text });
    let prepared: GmailPrepareSendResponse;
    try {
      prepared = await api.google.prepareSend({
        to: replyAddress,
        subject: ensureReplySubject(message.subject),
        text,
        replyTo: message.messageIdHeader
          ? {
              threadId: message.threadId,
              inReplyToMessageId: message.messageIdHeader,
              references: message.referencesHeader,
              // Backend uses this to remove UNREAD from the original
              // after a confirmed send. Best-effort: a failure here
              // surfaces in the response `reason` but never reverses
              // the send.
              sourceMessageId: message.id,
            }
          : undefined,
      });
    } catch (e) {
      setReplyState({ kind: "error", message: errorMessage(e).message });
      return;
    }
    const draft = prepared.draft;
    if (!draft.approvalId) {
      setReplyState({
        kind: "error",
        message: "Prepared draft missing approval id.",
      });
      return;
    }
    setReplyState({ kind: "approving", draft });
    try {
      await api.approvals.decide(draft.approvalId, {
        decision: "grant",
        reason: "Approved from Gmail focus renderer reply panel",
      });
    } catch (e) {
      setReplyState({ kind: "error", message: errorMessage(e).message });
      return;
    }
    setReplyState({ kind: "sending", draft });
    try {
      const sendResult: GmailSendResponse = await api.google.send({
        draftId: draft.id,
        approvalId: draft.approvalId,
      });
      if (sendResult.sent) {
        setReplyState({
          kind: "sent",
          draft: sendResult.draft,
          reason: sendResult.reason,
        });
        // Bump the shared inbox key so GoogleRails refetches and the
        // original message — now read — drops out of the Unread tab.
        requestRefresh();
        speak("Email sent.");
      } else {
        setReplyState({
          kind: "failed",
          draft: sendResult.draft,
          reason: sendResult.reason,
        });
        speak("That failed.");
      }
    } catch (e) {
      setReplyState({ kind: "error", message: errorMessage(e).message });
      speak("That failed.");
    }
  }, [message, replyState, requestRefresh]);

  // Expose draft/send/cancel as commands while this renderer is mounted.
  // The Waz header routes natural-language commands to these handlers
  // when this message is the active focus.
  useEffect(() => {
    const unregister = registerHandlers({
      draft: () => {
        if (replyState.kind === "hidden") onDraft();
      },
      send: () => {
        if (replyState.kind === "editing") void onSend();
      },
      cancel: () => onCancelReply(),
    });
    return unregister;
  }, [registerHandlers, replyState.kind, onDraft, onSend, onCancelReply, requestRefresh]);

  // ADR-0015: publish a structured active-context descriptor so the
  // Waz orchestrator can route natural-language commands here. The
  // getter is called at command time and reads via refs so it always
  // reflects the latest draft state.
  useEffect(() => {
    const unregister = registerActiveContext(() => {
      const s = stateRef.current;
      const r = replyStateRef.current;
      if (s.state !== "ok") return null;
      const m = s.value;
      const draftBody =
        r.kind === "editing"
          ? r.body
          : r.kind === "preparing"
            ? r.body
            : r.kind === "approving" || r.kind === "sending" || r.kind === "sent" || r.kind === "failed"
              ? r.draft.body
              : "";
      const desc: ActiveContextDescriptor = {
        kind: "gmail-message-draft",
        messageId: m.id,
        hasDraft: r.kind !== "hidden",
        draftBody,
        recipientAddress: m.from.address,
        subject: ensureReplySubject(m.subject),
        threadId: m.threadId ?? null,
        onModify: onModifyDraft,
      };
      return desc;
    });
    return unregister;
  }, [registerActiveContext, onModifyDraft]);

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

type ReplyState =
  | { kind: "hidden" }
  | { kind: "drafting" }
  | { kind: "editing"; body: string }
  | { kind: "preparing"; body: string }
  | { kind: "approving"; draft: GmailSendDraft }
  | { kind: "sending"; draft: GmailSendDraft }
  | { kind: "sent"; draft: GmailSendDraft; reason: string }
  | { kind: "failed"; draft: GmailSendDraft; reason: string }
  | { kind: "error"; message: string };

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

function buildReplyTemplate(message: GmailMessageDetail): string {
  const firstName =
    (message.from.name || message.from.address || "").split(/[\s@]/)[0] ?? "";
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const quoted = quoteOriginal(message);
  return `${greeting}\n\n[Your reply here — review before sending.]\n\n${quoted}`;
}

function quoteOriginal(message: GmailMessageDetail): string {
  const lines = (message.bodyText || message.snippet || "").split(/\r?\n/);
  const slice = lines.slice(0, 12).join("\n");
  const truncated = lines.length > 12 ? `${slice}\n...` : slice;
  const header = `On ${new Date(message.receivedAt).toLocaleString()}, ${
    message.from.name || message.from.address || "they"
  } wrote:`;
  const body = truncated
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return `${header}\n${body}`;
}

function ensureReplySubject(subject: string): string {
  const s = (subject ?? "").trim();
  if (!s) return "Re: (no subject)";
  return /^\s*re:/i.test(s) ? s : `Re: ${s}`;
}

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

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
