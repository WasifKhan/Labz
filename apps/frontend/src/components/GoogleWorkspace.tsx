import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CalendarEventDetail,
  CalendarEventDetailResponse,
  CalendarEventSnippet,
  CalendarSnippetsResponse,
  DriveFileDetail,
  DriveFileDetailResponse,
  DriveFilePreview,
  DriveFilePreviewResponse,
  DriveFileSnippet,
  DriveSnippetsResponse,
  GmailMessageDetail,
  GmailMessageDetailResponse,
  GmailPrepareSendResponse,
  GmailSendDraft,
  GmailSendResponse,
  GmailSnippet,
  GmailSnippetsResponse,
  GoogleStatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../lib/api";
import { isFocused, useFocus } from "./focus/context";
import type { FocusSelection } from "./focus/types";

/**
 * GoogleWorkspace — single, organised workspace surface for the
 * connected Google account. Replaces the original "three small cards"
 * proof-of-concept on the home page.
 *
 * Layout:
 *   - Left rail: tab strip (Gmail / Calendar / Drive) + scrollable
 *     list of items for the active surface. List items are buttons
 *     and update the selection in the URL hash so a refresh re-opens
 *     the same item.
 *   - Right: large detail panel. Shape depends on the selected item
 *     type. Empty state when nothing is picked.
 *
 * Gmail draft flow (in the detail panel):
 *   1. Click "Draft response" — Waz fills a conservative reply
 *      template using the original message context.
 *   2. The draft body is editable directly in the panel.
 *   3. Click "Send" — the existing approval-gated send path runs:
 *      prepare → grant approval → send. Threading is preserved via
 *      `replyTo` so Gmail attaches the reply to the original thread.
 */

type Surface = "gmail" | "calendar" | "drive";

type SelectedItem =
  | { kind: "gmail"; id: string }
  | { kind: "calendar"; id: string }
  | { kind: "drive"; id: string }
  | null;

type DrivePreviewState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; preview: DriveFilePreview }
  | { kind: "unsupported"; reason: string }
  | { kind: "error"; message: string };

type DetailState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "gmail"; message: GmailMessageDetail }
  | { kind: "calendar"; event: CalendarEventDetail }
  | { kind: "drive"; file: DriveFileDetail; preview: DrivePreviewState }
  | { kind: "error"; message: string };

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

export interface GoogleWorkspaceProps {
  status: Loadable<GoogleStatusResponse>;
}

export function GoogleWorkspace({ status }: GoogleWorkspaceProps) {
  const [surface, setSurface] = useState<Surface>("gmail");
  const [gmail, setGmail] = useState<Loadable<GmailSnippetsResponse>>({ state: "loading" });
  const [calendar, setCalendar] = useState<Loadable<CalendarSnippetsResponse>>({ state: "loading" });
  const [drive, setDrive] = useState<Loadable<DriveSnippetsResponse>>({ state: "loading" });
  const [selected, setSelected] = useState<SelectedItem>(null);
  const [detail, setDetail] = useState<DetailState>({ kind: "idle" });
  const [replyState, setReplyState] = useState<ReplyState>({ kind: "hidden" });

  const connected =
    status.state === "ok" && status.value.state === "connected";

  // Load the lists when the connection is live.
  useEffect(() => {
    if (!connected) {
      setGmail({ state: "ok", value: disconnectedEnvelope() as GmailSnippetsResponse });
      setCalendar({ state: "ok", value: disconnectedEnvelope() as CalendarSnippetsResponse });
      setDrive({ state: "ok", value: disconnectedEnvelope() as DriveSnippetsResponse });
      return;
    }
    let cancelled = false;
    setGmail({ state: "loading" });
    setCalendar({ state: "loading" });
    setDrive({ state: "loading" });
    void api.google
      .gmail(10)
      .then((v) => { if (!cancelled) setGmail({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setGmail(toErr(e)); });
    void api.google
      .calendar(8)
      .then((v) => { if (!cancelled) setCalendar({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setCalendar(toErr(e)); });
    void api.google
      .drive(8)
      .then((v) => { if (!cancelled) setDrive({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setDrive(toErr(e)); });
    return () => {
      cancelled = true;
    };
  }, [connected]);

  // Load the detail when selection changes.
  useEffect(() => {
    if (!selected) {
      setDetail({ kind: "idle" });
      setReplyState({ kind: "hidden" });
      return;
    }
    let cancelled = false;
    setDetail({ kind: "loading" });
    setReplyState({ kind: "hidden" });
    const loader = (() => {
      if (selected.kind === "gmail")
        return api.google.gmailMessage(selected.id).then((res) =>
          handleDetail<GmailMessageDetailResponse>(res, (v) => {
            if (v.state === "connected") setDetail({ kind: "gmail", message: v.message });
            else setDetail({ kind: "error", message: v.reason });
          }),
        );
      if (selected.kind === "calendar")
        return api.google.calendarEvent(selected.id).then((res) =>
          handleDetail<CalendarEventDetailResponse>(res, (v) => {
            if (v.state === "connected") setDetail({ kind: "calendar", event: v.event });
            else setDetail({ kind: "error", message: v.reason });
          }),
        );
      return api.google.driveFile(selected.id).then((res) =>
        handleDetail<DriveFileDetailResponse>(res, (v) => {
          if (v.state !== "connected") {
            setDetail({ kind: "error", message: v.reason });
            return;
          }
          setDetail({
            kind: "drive",
            file: v.file,
            preview: { kind: "loading" },
          });
          // Kick off the preview fetch in the background. Failures
          // collapse into the unsupported / error states inside the
          // detail panel; they never replace the file detail itself.
          void api.google
            .driveFilePreview(v.file.id)
            .then((res2) => {
              if (cancelled) return;
              if (res2.state === "connected") {
                setDetail((prev) =>
                  prev.kind === "drive" && prev.file.id === v.file.id
                    ? { ...prev, preview: { kind: "ok", preview: res2.preview } }
                    : prev,
                );
              } else if (res2.state === "unsupported") {
                setDetail((prev) =>
                  prev.kind === "drive" && prev.file.id === v.file.id
                    ? { ...prev, preview: { kind: "unsupported", reason: res2.reason } }
                    : prev,
                );
              } else {
                setDetail((prev) =>
                  prev.kind === "drive" && prev.file.id === v.file.id
                    ? { ...prev, preview: { kind: "error", message: res2.reason } }
                    : prev,
                );
              }
            })
            .catch((e) => {
              if (cancelled) return;
              setDetail((prev) =>
                prev.kind === "drive" && prev.file.id === v.file.id
                  ? { ...prev, preview: { kind: "error", message: errorMessage(e).message } }
                  : prev,
              );
            });
        }),
      );
    })();
    function handleDetail<T>(res: T, apply: (v: T) => void) {
      if (cancelled) return;
      apply(res);
    }
    loader.catch((e) => {
      if (cancelled) return;
      setDetail({ kind: "error", message: errorMessage(e).message });
    });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const senderEmail =
    status.state === "ok" && status.value.state === "connected"
      ? status.value.identity?.email ?? null
      : null;
  const senderDisplayName =
    status.state === "ok" && status.value.state === "connected"
      ? status.value.identity?.displayName ?? null
      : null;

  // ---- Reply flow ----------------------------------------------------

  const onDraft = useCallback(() => {
    if (detail.kind !== "gmail") return;
    const messageId = detail.message.id;
    const fallback = () =>
      buildReplyTemplate({
        original: detail.message,
        senderDisplayName,
      });
    setReplyState({ kind: "drafting" });
    // ADR-0011 path: ask the backend's LLM-powered draft-suggest
    // endpoint to produce a real first draft. Falls back to the
    // deterministic template if the LLM is unconfigured or fails —
    // drafts always exist, only quality varies.
    void api.google
      .suggestDraft({ messageId })
      .then((res) => {
        const body = res.body.trim().length > 0 ? res.body : fallback();
        setReplyState({ kind: "editing", body });
      })
      .catch(() => {
        setReplyState({ kind: "editing", body: fallback() });
      });
  }, [detail, senderDisplayName]);

  const onCancelReply = useCallback(() => {
    setReplyState({ kind: "hidden" });
  }, []);

  const onSend = useCallback(
    async (bodyOverride?: string) => {
      if (detail.kind !== "gmail") return;
      const current = replyState;
      if (current.kind !== "editing") return;
      const text = (bodyOverride ?? current.body).trim();
      if (!text) {
        setReplyState({ kind: "error", message: "Reply body is empty." });
        return;
      }
      const message = detail.message;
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
          reason: "Approved from GoogleWorkspace reply panel",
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
        } else {
          setReplyState({
            kind: "failed",
            draft: sendResult.draft,
            reason: sendResult.reason,
          });
        }
      } catch (e) {
        setReplyState({ kind: "error", message: errorMessage(e).message });
      }
    },
    [detail, replyState],
  );

  // ---- Render --------------------------------------------------------

  return (
    <section className="gw" aria-label="Google workspace">
      <header className="gw-head">
        <h2 className="gw-title">Google workspace</h2>
        <GwStatus status={status} />
      </header>

      <div className="gw-body">
        <aside className="gw-rail" aria-label="Google service list">
          <nav className="gw-tabs" role="tablist">
            <GwTab id="gmail" active={surface} onClick={setSurface} label="Inbox" count={countOf(gmail)} />
            <GwTab id="calendar" active={surface} onClick={setSurface} label="Calendar" count={countOf(calendar)} />
            <GwTab id="drive" active={surface} onClick={setSurface} label="Drive" count={countOf(drive)} />
          </nav>

          <div className="gw-list-wrap" role="tabpanel">
            {surface === "gmail" ? (
              <GmailList
                data={gmail}
                selectedId={selected?.kind === "gmail" ? selected.id : null}
                onSelect={(id) => setSelected({ kind: "gmail", id })}
              />
            ) : null}
            {surface === "calendar" ? (
              <CalendarList
                data={calendar}
                selectedId={selected?.kind === "calendar" ? selected.id : null}
                onSelect={(id) => setSelected({ kind: "calendar", id })}
              />
            ) : null}
            {surface === "drive" ? (
              <DriveList
                data={drive}
                selectedId={selected?.kind === "drive" ? selected.id : null}
                onSelect={(id) => setSelected({ kind: "drive", id })}
              />
            ) : null}
          </div>
        </aside>

        <main className="gw-detail" aria-label="Selected item detail">
          <DetailView
            detail={detail}
            replyState={replyState}
            senderEmail={senderEmail}
            onDraft={onDraft}
            onCancelReply={onCancelReply}
            onChangeBody={(b) => setReplyState({ kind: "editing", body: b })}
            onSend={onSend}
          />
        </main>
      </div>
    </section>
  );
}

// ---------- Tab strip -----------------------------------------------------

function GwTab({
  id,
  active,
  onClick,
  label,
  count,
}: {
  id: Surface;
  active: Surface;
  onClick: (s: Surface) => void;
  label: string;
  count: number | null;
}) {
  const selected = id === active;
  return (
    <button
      type="button"
      className={selected ? "gw-tab gw-tab-active" : "gw-tab"}
      role="tab"
      aria-selected={selected}
      onClick={() => onClick(id)}
    >
      <span>{label}</span>
      {count !== null ? <span className="gw-tab-count">{count}</span> : null}
    </button>
  );
}

// ---------- Gmail list ---------------------------------------------------

function GmailList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<GmailSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="Inbox is empty." />;
  return (
    <ul className="gw-list" aria-label="Gmail messages">
      {items.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            className={
              m.id === selectedId ? "gw-row gw-row-active" : "gw-row"
            }
            onClick={() => onSelect(m.id)}
            aria-current={m.id === selectedId}
          >
            <GmailRow m={m} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function GmailRow({ m }: { m: GmailSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className={m.unread ? "gw-from gw-from-unread" : "gw-from"}>
          {m.fromName || m.fromAddress || "(unknown)"}
        </span>
        <span className="gw-when">{formatRelative(m.receivedAt)}</span>
      </div>
      <div className="gw-row-line">
        <span className={m.unread ? "gw-subj gw-subj-unread" : "gw-subj"}>
          {m.subject || "(no subject)"}
        </span>
      </div>
      <div className="gw-row-snippet">{m.snippet}</div>
    </>
  );
}

// ---------- Calendar list ------------------------------------------------

function CalendarList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<CalendarSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="No upcoming events." />;
  return (
    <ul className="gw-list" aria-label="Upcoming calendar events">
      {items.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            className={
              e.id === selectedId ? "gw-row gw-row-active" : "gw-row"
            }
            onClick={() => onSelect(e.id)}
            aria-current={e.id === selectedId}
          >
            <CalendarRow e={e} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function CalendarRow({ e }: { e: CalendarEventSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className="gw-subj gw-subj-unread">{e.summary}</span>
        <span className={e.allDay ? "gw-tag" : "gw-tag gw-tag-time"}>
          {e.allDay ? "DAY" : "EV"}
        </span>
      </div>
      <div className="gw-row-line">
        <span className="gw-when">{formatEventWindow(e.start, e.end, e.allDay)}</span>
      </div>
      {e.locationPreview || e.hasAttendees ? (
        <div className="gw-row-snippet">
          {e.locationPreview ? e.locationPreview : ""}
          {e.locationPreview && e.hasAttendees ? " · " : ""}
          {e.hasAttendees ? "others invited" : ""}
        </div>
      ) : null}
    </>
  );
}

// ---------- Drive list ---------------------------------------------------

function DriveList({
  data,
  selectedId,
  onSelect,
}: {
  data: Loadable<DriveSnippetsResponse>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (data.state === "loading") return <ListSkeleton />;
  if (data.state === "error") return <ListError message={data.message} />;
  if (data.value.state === "disconnected") return <ListMuted text={data.value.reason} />;
  const items = data.value.items;
  if (items.length === 0) return <ListMuted text="No recent files." />;
  return (
    <ul className="gw-list" aria-label="Recent Drive files">
      {items.map((f) => (
        <li key={f.id}>
          <button
            type="button"
            className={
              f.id === selectedId ? "gw-row gw-row-active" : "gw-row"
            }
            onClick={() => onSelect(f.id)}
            aria-current={f.id === selectedId}
          >
            <DriveRow f={f} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function DriveRow({ f }: { f: DriveFileSnippet }) {
  return (
    <>
      <div className="gw-row-line gw-row-top">
        <span className="gw-subj gw-subj-unread">{f.name}</span>
        <span className="gw-tag">{shortMime(f.mimeType)}</span>
      </div>
      <div className="gw-row-line">
        <span className="gw-when">Modified {formatRelative(f.modifiedAt)}</span>
      </div>
      <div className="gw-row-snippet">{f.mimeType}</div>
    </>
  );
}

// ---------- Detail panel ------------------------------------------------

function DetailView({
  detail,
  replyState,
  senderEmail,
  onDraft,
  onCancelReply,
  onChangeBody,
  onSend,
}: {
  detail: DetailState;
  replyState: ReplyState;
  senderEmail: string | null;
  onDraft: () => void;
  onCancelReply: () => void;
  onChangeBody: (b: string) => void;
  onSend: (bodyOverride?: string) => void;
}) {
  if (detail.kind === "idle")
    return (
      <div className="gw-empty">
        <div className="gw-empty-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M3.5 6 12 13 20.5 6" />
          </svg>
        </div>
        <p className="gw-empty-title">Nothing selected.</p>
        <p className="gw-empty-sub">
          Pick an inbox message, a calendar event, or a Drive file from the list
          on the left to see details here.
        </p>
      </div>
    );
  if (detail.kind === "loading") return <DetailSkeleton />;
  if (detail.kind === "error") return <DetailError message={detail.message} />;
  if (detail.kind === "calendar") return <CalendarDetail event={detail.event} />;
  if (detail.kind === "drive")
    return <DriveDetail file={detail.file} preview={detail.preview} />;
  return (
    <GmailDetail
      message={detail.message}
      replyState={replyState}
      senderEmail={senderEmail}
      onDraft={onDraft}
      onCancelReply={onCancelReply}
      onChangeBody={onChangeBody}
      onSend={onSend}
    />
  );
}

function GmailDetail({
  message,
  replyState,
  senderEmail,
  onDraft,
  onCancelReply,
  onChangeBody,
  onSend,
}: {
  message: GmailMessageDetail;
  replyState: ReplyState;
  senderEmail: string | null;
  onDraft: () => void;
  onCancelReply: () => void;
  onChangeBody: (b: string) => void;
  onSend: (bodyOverride?: string) => void;
}) {
  const replyVisible = replyState.kind !== "hidden";
  const sendingOrDone =
    replyState.kind === "preparing" ||
    replyState.kind === "approving" ||
    replyState.kind === "sending" ||
    replyState.kind === "sent" ||
    replyState.kind === "failed";
  return (
    <article className="gw-mail">
      <header className="gw-mail-head">
        <h3 className="gw-mail-subject">{message.subject || "(no subject)"}</h3>
        <p className="gw-mail-meta">
          <strong>{message.from.name}</strong>
          {message.from.address ? ` <${message.from.address}>` : ""}
          {" · "}
          {formatAbsolute(message.receivedAt)}
        </p>
        {message.to.length > 0 ? (
          <p className="gw-mail-meta gw-mail-recipients">
            <span className="muted">To:</span>{" "}
            {message.to.map((r) => r.address || r.name).join(", ")}
          </p>
        ) : null}
        {message.cc.length > 0 ? (
          <p className="gw-mail-meta gw-mail-recipients">
            <span className="muted">Cc:</span>{" "}
            {message.cc.map((r) => r.address || r.name).join(", ")}
          </p>
        ) : null}
        {message.threadMessageCount > 1 ? (
          <p className="gw-mail-meta muted">
            Thread: {message.threadMessageCount} messages
          </p>
        ) : null}
        {message.attachments.length > 0 ? (
          <ul className="gw-mail-attachments" aria-label="Attachments">
            {message.attachments.map((a) => (
              <li key={a.attachmentId} className="gw-mail-attachment">
                <span className="gw-tag">{shortMime(a.mimeType)}</span>
                <span className="gw-mail-attachment-name">{a.filename}</span>
                {a.size ? (
                  <span className="muted">{formatBytes(a.size)}</span>
                ) : null}
                <span className="gw-mail-attachment-actions">
                  <a
                    className="gw-btn gw-btn-ghost gw-btn-sm"
                    href={attachmentUrl(message.id, a.attachmentId, "inline")}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`View ${a.filename}`}
                  >
                    View
                  </a>
                  <a
                    className="gw-btn gw-btn-ghost gw-btn-sm"
                    href={attachmentUrl(message.id, a.attachmentId, "download")}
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
        {message.bodyText || message.snippet || "(no plain-text body)"}
      </pre>

      <footer className="gw-mail-foot">
        {!replyVisible ? (
          <button type="button" className="gw-btn gw-btn-primary" onClick={onDraft}>
            Draft response
          </button>
        ) : null}
        {replyState.kind === "drafting" ? (
          <span className="muted gw-mail-status">Drafting reply…</span>
        ) : null}
      </footer>

      {replyState.kind === "editing" ||
      replyState.kind === "preparing" ||
      replyState.kind === "approving" ||
      replyState.kind === "sending" ||
      replyState.kind === "sent" ||
      replyState.kind === "failed" ||
      replyState.kind === "error" ? (
        <ReplyPanel
          state={replyState}
          senderEmail={senderEmail}
          recipientAddress={message.from.address}
          subject={ensureReplySubject(message.subject)}
          inThread={Boolean(message.messageIdHeader)}
          onCancel={onCancelReply}
          onChangeBody={onChangeBody}
          onSend={onSend}
          disabled={sendingOrDone || replyState.kind === "error"}
        />
      ) : null}
    </article>
  );
}

function ReplyPanel({
  state,
  senderEmail,
  recipientAddress,
  subject,
  inThread,
  onCancel,
  onChangeBody,
  onSend,
  disabled,
}: {
  state: Exclude<ReplyState, { kind: "hidden" } | { kind: "drafting" }>;
  senderEmail: string | null;
  recipientAddress: string;
  subject: string;
  inThread: boolean;
  onCancel: () => void;
  onChangeBody: (b: string) => void;
  onSend: (bodyOverride?: string) => void;
  disabled: boolean;
}) {
  const isEditing = state.kind === "editing";
  const body = isEditing ? state.body : derivedBody(state);
  const status = describeReplyStatus(state);
  const finalised = state.kind === "sent" || state.kind === "failed";
  const draftRef = useRef<HTMLTextAreaElement | null>(null);
  // Auto-grow textarea on edits.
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
          disabled={state.kind === "sending" || state.kind === "approving" || state.kind === "preparing"}
        >
          {finalised ? "Close" : "Discard"}
        </button>
      </header>

      <dl className="gw-reply-meta">
        <dt>From</dt>
        <dd>{senderEmail ?? "(not connected)"}</dd>
        <dt>To</dt>
        <dd>{recipientAddress || <span className="error">unknown</span>}</dd>
        <dt>Subject</dt>
        <dd>{subject}</dd>
        {inThread ? (
          <>
            <dt>Thread</dt>
            <dd className="muted">Will attach to original thread</dd>
          </>
        ) : (
          <>
            <dt>Thread</dt>
            <dd className="muted">
              Original message has no Message-Id; sending as a new message.
            </dd>
          </>
        )}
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
          onClick={() => onSend()}
          disabled={
            !isEditing ||
            !body.trim() ||
            !recipientAddress ||
            disabled
          }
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

function derivedBody(state: Exclude<ReplyState, { kind: "hidden" } | { kind: "drafting" } | { kind: "editing" }>) {
  if (state.kind === "preparing") return state.body;
  if (state.kind === "approving" || state.kind === "sending") return state.draft.body;
  if (state.kind === "sent" || state.kind === "failed") return state.draft.body;
  return "";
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

// ---------- Calendar / Drive detail -------------------------------------

function CalendarDetail({ event }: { event: CalendarEventDetail }) {
  return (
    <article className="gw-event">
      <header className="gw-event-head">
        <h3 className="gw-event-title">{event.summary}</h3>
        <p className="gw-event-when">
          {formatEventWindow(event.start, event.end, event.allDay)}
        </p>
      </header>
      <dl className="gw-event-meta">
        {event.location ? (
          <>
            <dt>Location</dt>
            <dd>{event.location}</dd>
          </>
        ) : null}
        {event.meetingLink ? (
          <>
            <dt>Meeting link</dt>
            <dd>
              <a href={event.meetingLink} target="_blank" rel="noreferrer">
                {event.meetingLink}
              </a>
            </dd>
          </>
        ) : null}
        {event.htmlLink ? (
          <>
            <dt>Open in Calendar</dt>
            <dd>
              <a href={event.htmlLink} target="_blank" rel="noreferrer">
                Google Calendar →
              </a>
            </dd>
          </>
        ) : null}
        {event.status ? (
          <>
            <dt>Status</dt>
            <dd className="muted">{event.status}</dd>
          </>
        ) : null}
      </dl>

      {event.description ? (
        <pre className="gw-event-description">{event.description}</pre>
      ) : null}

      {event.attendees.length > 0 ? (
        <section className="gw-event-attendees">
          <h4>Attendees ({event.attendees.length})</h4>
          <ul>
            {event.attendees.map((a) => (
              <li key={a.email} className={a.self ? "gw-attendee gw-attendee-self" : "gw-attendee"}>
                <span className="gw-attendee-name">
                  {a.displayName || a.email || "(unknown)"}
                </span>
                {a.email && a.displayName ? (
                  <span className="muted gw-attendee-addr">{a.email}</span>
                ) : null}
                <span className={`gw-attendee-status status-${a.responseStatus}`}>
                  {a.responseStatus}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

function DriveDetail({
  file,
  preview,
}: {
  file: DriveFileDetail;
  preview: DrivePreviewState;
}) {
  return (
    <article className="gw-file">
      <header className="gw-file-head">
        <h3 className="gw-file-title">{file.name}</h3>
        <p className="gw-file-meta">
          {prettyMime(file.mimeType)}
          {file.size ? ` · ${formatBytes(file.size)}` : ""}
          {file.modifiedAt ? ` · modified ${formatRelative(file.modifiedAt)}` : ""}
        </p>
      </header>
      <dl className="gw-file-detail">
        <dt>MIME type</dt>
        <dd className="mono">{file.mimeType}</dd>
        {file.parents.length > 0 ? (
          <>
            <dt>Folder ids</dt>
            <dd className="mono muted">{file.parents.join(", ")}</dd>
          </>
        ) : null}
        {file.webViewLink ? (
          <>
            <dt>Open in Drive</dt>
            <dd>
              <a href={file.webViewLink} target="_blank" rel="noreferrer">
                {file.webViewLink}
              </a>
            </dd>
          </>
        ) : null}
        {file.trashed ? (
          <>
            <dt>Status</dt>
            <dd className="err">In trash</dd>
          </>
        ) : null}
      </dl>

      <DrivePreviewPanel state={preview} />
    </article>
  );
}

function DrivePreviewPanel({ state }: { state: DrivePreviewState }) {
  if (state.kind === "loading") {
    return (
      <div className="gw-preview gw-preview-loading">
        <p className="muted">Loading preview…</p>
      </div>
    );
  }
  if (state.kind === "unsupported") {
    return (
      <p className="muted gw-file-note">
        {state.reason} Use the &quot;Open in Drive&quot; link above to view the
        file.
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <p className="error gw-file-note" role="alert">
        Preview failed: {state.message}
      </p>
    );
  }
  if (state.kind === "ok") {
    const { preview } = state;
    return (
      <section className="gw-preview" aria-label="File preview">
        <header className="gw-preview-head">
          <h4>Preview</h4>
          <span className="muted gw-preview-meta">
            {prettyMime(preview.mimeType)} · {formatBytes(preview.byteSize)}
            {preview.truncated ? " · truncated" : ""}
          </span>
        </header>
        <pre className="gw-preview-body">{preview.text || "(empty)"}</pre>
        {preview.truncated ? (
          <p className="muted gw-preview-note">
            Preview is truncated. Open the file in Drive for the full content.
          </p>
        ) : null}
      </section>
    );
  }
  return null;
}

// ---------- Header / status ----------------------------------------------

function GwStatus({ status }: { status: Loadable<GoogleStatusResponse> }) {
  if (status.state === "loading") {
    return <span className="gw-status muted">Checking Google…</span>;
  }
  if (status.state === "error") {
    return <span className="gw-status err">{status.message}</span>;
  }
  const s = status.value;
  if (s.state === "connected") {
    return (
      <div className="gw-status-row">
        <span className="gw-status ok">
          Connected{s.identity?.email ? ` as ${s.identity.email}` : ""}
        </span>
        <button
          type="button"
          className="gw-btn gw-btn-ghost"
          onClick={() => {
            void api.google.disconnect().then(() => window.location.reload());
          }}
        >
          Disconnect
        </button>
      </div>
    );
  }
  return (
    <div className="gw-status-row">
      <span className="gw-status muted">{s.reason}</span>
      <button
        type="button"
        className="gw-btn gw-btn-primary"
        disabled={s.state === "not-configured"}
        onClick={() => {
          void api.google.authUrl().then((u) => {
            window.location.href = u.url;
          });
        }}
      >
        Connect Google
      </button>
    </div>
  );
}

// ---------- Shared primitives -------------------------------------------

function ListSkeleton() {
  return (
    <ul className="gw-skeleton" aria-hidden="true">
      <li /> <li /> <li /> <li />
    </ul>
  );
}

function ListMuted({ text }: { text: string }) {
  return <p className="gw-list-msg muted">{text}</p>;
}

function ListError({ message }: { message: string }) {
  return <p className="gw-list-msg err" role="alert">{message}</p>;
}

function DetailSkeleton() {
  return (
    <div className="gw-skel-detail" aria-hidden="true">
      <div className="gw-skel-line" />
      <div className="gw-skel-line gw-skel-line-short" />
      <div className="gw-skel-block" />
    </div>
  );
}

function DetailError({ message }: { message: string }) {
  return (
    <div className="gw-empty">
      <p className="gw-empty-title err">Couldn&apos;t load details.</p>
      <p className="gw-empty-sub">{message}</p>
    </div>
  );
}

// ---------- Helpers ------------------------------------------------------

function disconnectedEnvelope() {
  return {
    state: "disconnected" as const,
    reason: "Google is not connected. Click 'Connect Google' to start consent.",
    timestamp: new Date().toISOString(),
  };
}

function countOf(
  data: Loadable<{ state: "connected" | "disconnected"; items?: unknown[] }>,
): number | null {
  if (data.state !== "ok") return null;
  if (data.value.state !== "connected") return null;
  return Array.isArray(data.value.items) ? data.value.items.length : 0;
}

function toErr(e: unknown): Loadable<never> {
  const { message, code } = errorMessage(e);
  return { state: "error", message, code };
}

function buildReplyTemplate({
  original,
  senderDisplayName,
}: {
  original: GmailMessageDetail;
  senderDisplayName: string | null;
}): string {
  const firstName = (original.from.name || original.from.address || "").split(/[\s@]/)[0] ?? "";
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const closing = senderDisplayName ? `\n\nThanks,\n${senderDisplayName}` : "";
  const quoted = quoteOriginal(original);
  return `${greeting}\n\n[Your reply here — review before sending.]${closing}\n\n${quoted}`;
}

function quoteOriginal(message: GmailMessageDetail): string {
  const lines = (message.bodyText || message.snippet || "").split(/\r?\n/);
  const slice = lines.slice(0, 12).join("\n");
  const truncated = lines.length > 12 ? `${slice}\n...` : slice;
  const header = `On ${formatAbsolute(message.receivedAt)}, ${message.from.name || message.from.address || "they"} wrote:`;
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

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  const m = Math.round(Math.abs(diff) / 60_000);
  if (m < 1) return diff >= 0 ? "just now" : "now";
  if (m < 60) return `${m}m${diff >= 0 ? " ago" : ""}`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h${diff >= 0 ? " ago" : ""}`;
  const d = Math.round(h / 24);
  return `${d}d${diff >= 0 ? " ago" : ""}`;
}

function formatAbsolute(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatEventWindow(start: string, end: string, allDay: boolean): string {
  if (allDay) return `All day · ${start}`;
  const s = new Date(start);
  const e = new Date(end);
  if (!Number.isFinite(s.getTime())) return start;
  const day = s.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const time = s.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const endTime = Number.isFinite(e.getTime())
    ? e.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : "";
  return `${day} · ${time}${endTime ? ` – ${endTime}` : ""}`;
}

function shortMime(mime: string): string {
  if (!mime) return "FILE";
  if (mime.includes("spreadsheet")) return "XLS";
  if (mime.includes("document")) return "DOC";
  if (mime.includes("presentation")) return "PPT";
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("image")) return "IMG";
  if (mime.includes("video")) return "VID";
  if (mime.includes("audio")) return "AUD";
  if (mime.includes("folder")) return "DIR";
  if (mime.includes("zip") || mime.includes("compressed")) return "ZIP";
  return "FILE";
}

function prettyMime(mime: string): string {
  const map: Record<string, string> = {
    "application/vnd.google-apps.document": "Google Doc",
    "application/vnd.google-apps.spreadsheet": "Google Sheet",
    "application/vnd.google-apps.presentation": "Google Slides",
    "application/vnd.google-apps.folder": "Folder",
    "application/pdf": "PDF",
    "application/zip": "ZIP archive",
  };
  return map[mime] ?? mime;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Test-only exports so the helpers can be unit-tested without
// mounting the full component tree.
export const __testing = { buildReplyTemplate, ensureReplySubject, quoteOriginal };

// =====================================================================
// Rail + Focus split (frontend/CLAUDE.md §9 — no full-width stacked
// sections). `GoogleRails` lives in the side column; `GoogleFocusView`
// fills the centered Focus Panel when an item is picked. Selection
// state is owned by `App.tsx`.
// =====================================================================

export interface GoogleRailsProps {
  status: Loadable<GoogleStatusResponse>;
}

export function GoogleRails({ status }: GoogleRailsProps) {
  const { focus, toggleFocus } = useFocus();
  const onSelectGmail = (id: string) =>
    toggleFocus({ kind: "gmail-message", id });
  const onSelectCalendar = (id: string) =>
    toggleFocus({ kind: "calendar-event", id });
  const onSelectDrive = (id: string) => toggleFocus({ kind: "drive-file", id });
  const idForKind = (kind: FocusSelection["kind"]): string | null =>
    focus && focus.kind === kind ? focus.id : null;
  void isFocused;
  const [gmail, setGmail] = useState<Loadable<GmailSnippetsResponse>>({ state: "loading" });
  const [calendar, setCalendar] = useState<Loadable<CalendarSnippetsResponse>>({ state: "loading" });
  const [drive, setDrive] = useState<Loadable<DriveSnippetsResponse>>({ state: "loading" });

  const connected =
    status.state === "ok" && status.value.state === "connected";

  useEffect(() => {
    if (!connected) {
      setGmail({ state: "ok", value: disconnectedEnvelope() as GmailSnippetsResponse });
      setCalendar({ state: "ok", value: disconnectedEnvelope() as CalendarSnippetsResponse });
      setDrive({ state: "ok", value: disconnectedEnvelope() as DriveSnippetsResponse });
      return;
    }
    let cancelled = false;
    setGmail({ state: "loading" });
    setCalendar({ state: "loading" });
    setDrive({ state: "loading" });
    void api.google
      .gmail(6)
      .then((v) => { if (!cancelled) setGmail({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setGmail(toErr(e)); });
    void api.google
      .calendar(5)
      .then((v) => { if (!cancelled) setCalendar({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setCalendar(toErr(e)); });
    void api.google
      .drive(5)
      .then((v) => { if (!cancelled) setDrive({ state: "ok", value: v }); })
      .catch((e) => { if (!cancelled) setDrive(toErr(e)); });
    return () => {
      cancelled = true;
    };
  }, [connected]);

  return (
    <>
      <RailPanel
        title="Inbox"
        subtitle="Gmail"
        count={countOf(gmail)}
        state={panelStateOf(gmail)}
      >
        <GmailList
          data={gmail}
          selectedId={idForKind("gmail-message")}
          onSelect={onSelectGmail}
        />
      </RailPanel>
      <RailPanel
        title="Calendar"
        subtitle="Upcoming"
        count={countOf(calendar)}
        state={panelStateOf(calendar)}
      >
        <CalendarList
          data={calendar}
          selectedId={idForKind("calendar-event")}
          onSelect={onSelectCalendar}
        />
      </RailPanel>
      <RailPanel
        title="Drive"
        subtitle="Recent"
        count={countOf(drive)}
        state={panelStateOf(drive)}
      >
        <DriveList
          data={drive}
          selectedId={idForKind("drive-file")}
          onSelect={onSelectDrive}
        />
      </RailPanel>
    </>
  );
}

function panelStateOf(
  data: Loadable<{ state: "connected" | "disconnected" }>,
): "loading" | "ready" | "disconnected" | "error" {
  if (data.state === "loading") return "loading";
  if (data.state === "error") return "error";
  return data.value.state === "connected" ? "ready" : "disconnected";
}

function RailPanel({
  title,
  subtitle,
  count,
  state,
  children,
}: {
  title: string;
  subtitle?: string;
  count: number | null;
  state: "loading" | "ready" | "disconnected" | "error";
  children: React.ReactNode;
}) {
  return (
    <article className={`waz-panel waz-panel-${state}`} aria-label={title}>
      <header className="waz-panel-head">
        <h3>{title}</h3>
        {subtitle ? <span className="waz-panel-sub">{subtitle}</span> : null}
        {count !== null ? (
          <span className="rail-count">{count}</span>
        ) : null}
        <span className={`waz-panel-dot waz-panel-dot-${state}`} aria-hidden="true" />
      </header>
      <div className="waz-panel-body rail-list">{children}</div>
    </article>
  );
}

