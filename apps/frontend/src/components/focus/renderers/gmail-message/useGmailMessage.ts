import { useCallback, useEffect, useRef, useState } from "react";
import type {
  GmailMessageDetail,
  GmailPrepareSendResponse,
  GmailSendDraft,
  GmailSendResponse,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../../lib/api";
import { speak } from "../../../../lib/voice";
import {
  useCommand,
  type ActiveContextDescriptor,
} from "../../../command/context";
import { useInboxRefresh } from "../../../integrations";

/**
 * Renderer-scoped data hook for `GmailMessageRenderer`.
 *
 * Owns:
 *   - The Loadable<GmailMessageDetail> fetch state.
 *   - The reply state machine (drafting / editing / preparing / approving /
 *     sending / sent / failed / error).
 *   - The mark-as-read affordance state.
 *   - Command-router handler registration (draft / send / cancel).
 *   - ADR-0015 active-context descriptor publication.
 *
 * The renderer file consumes this hook at the top of its component
 * and renders the same JSX as the pre-refactor file. Effect bodies
 * are byte-equivalent moves from the renderer.
 */

export type ReplyState =
  | { kind: "hidden" }
  | { kind: "drafting" }
  | { kind: "editing"; body: string }
  | { kind: "preparing"; body: string }
  | { kind: "approving"; draft: GmailSendDraft }
  | { kind: "sending"; draft: GmailSendDraft }
  | { kind: "sent"; draft: GmailSendDraft; reason: string }
  | { kind: "failed"; draft: GmailSendDraft; reason: string }
  | { kind: "error"; message: string };

export interface MarkState {
  pending: boolean;
  done: boolean;
  error: string | null;
}

export interface UseGmailMessageResult {
  state: Loadable<GmailMessageDetail>;
  replyState: ReplyState;
  markState: MarkState;
  onDraft: () => void;
  onCancelReply: () => void;
  onChangeBody: (body: string) => void;
  onSend: () => Promise<void>;
  onMarkRead: () => Promise<void>;
}

export function useGmailMessage(messageId: string): UseGmailMessageResult {
  const [state, setState] = useState<Loadable<GmailMessageDetail>>({
    state: "loading",
  });
  const [replyState, setReplyState] = useState<ReplyState>({ kind: "hidden" });
  // Mark-as-read affordance state. `pending` shows the in-flight chip
  // on the header action; `done` flips the visual unread state in the
  // detail view; `error` surfaces an inline failure message.
  const [markState, setMarkState] = useState<MarkState>({
    pending: false,
    done: false,
    error: null,
  });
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
          // re-throwing — LabzHeader catches and renders it.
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
          throw new Error("Labz couldn't produce a revised draft.");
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
  // The Labz header routes natural-language commands to these handlers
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
  // Labz orchestrator can route natural-language commands here. The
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

  return {
    state,
    replyState,
    markState,
    onDraft,
    onCancelReply,
    onChangeBody,
    onSend,
    onMarkRead,
  };
}

// ---------- Helpers (renderer-internal) -----------------------------------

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

export function ensureReplySubject(subject: string): string {
  const s = (subject ?? "").trim();
  if (!s) return "Re: (no subject)";
  return /^\s*re:/i.test(s) ? s : `Re: ${s}`;
}
