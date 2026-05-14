import { useEffect, useMemo, useRef, useState } from "react";
import type {
  GmailPrepareSendResponse,
  GmailRecipientSuggestion,
  GmailRecipientSuggestionsResponse,
  GmailSendDraft,
  GmailSendResponse,
  GoogleStatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../lib/api";

/**
 * Email composer panel — ADR-0006.
 *
 * Two-stage send:
 *   1. POST /api/google/gmail/prepare-send  → returns draft + approvalId
 *   2. POST /api/approvals/:id/decision     → operator grants
 *   3. POST /api/google/gmail/send          → backend calls Gmail.send
 *
 * The "From" address is read-only and reflects the connected Google
 * account. The panel never displays the gmail.send scope as already
 * granted unless the backend's `gmail-send` surface reports enabled.
 */

export interface EmailComposerProps {
  /** Optional shared status; when omitted, the composer fetches its own. */
  status?: Loadable<GoogleStatusResponse>;
}

type ComposerState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | {
      kind: "prepared";
      draft: GmailSendDraft;
      warnings: string[];
    }
  | { kind: "approving"; draft: GmailSendDraft }
  | { kind: "sending"; draft: GmailSendDraft }
  | { kind: "sent"; draft: GmailSendDraft; reason: string }
  | { kind: "failed"; draft: GmailSendDraft; reason: string }
  | { kind: "error"; message: string };

export function EmailComposer({ status: externalStatus }: EmailComposerProps) {
  const [internalStatus, setInternalStatus] = useState<Loadable<GoogleStatusResponse>>({
    state: "loading",
  });
  const status = externalStatus ?? internalStatus;

  useEffect(() => {
    if (externalStatus) return;
    let cancelled = false;
    api.google
      .status()
      .then((v) => {
        if (!cancelled) setInternalStatus({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setInternalStatus({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [externalStatus]);

  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [composerState, setComposerState] = useState<ComposerState>({ kind: "idle" });
  const [suggestions, setSuggestions] = useState<
    Loadable<GmailRecipientSuggestionsResponse>
  >({ state: "loading" });
  const [showSuggestions, setShowSuggestions] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Pull connection state for header + per-surface gates.
  const conn = useMemo(() => deriveConnection(status), [status]);

  useEffect(() => {
    if (!conn.gmailReadEnabled) {
      setSuggestions({
        state: "ok",
        value: {
          state: "disconnected",
          reason: "Gmail read access not granted — autocomplete disabled.",
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }
    let cancelled = false;
    api.google
      .gmailRecipientSuggestions()
      .then((v) => {
        if (!cancelled) setSuggestions({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setSuggestions({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [conn.gmailReadEnabled]);

  const filteredSuggestions = useMemo(
    () => filterSuggestions(suggestions, to),
    [suggestions, to],
  );

  async function handlePrepare() {
    setComposerState({ kind: "preparing" });
    try {
      const result: GmailPrepareSendResponse = await api.google.prepareSend({
        to,
        subject,
        text: body,
      });
      setComposerState({
        kind: "prepared",
        draft: result.draft,
        warnings: result.warnings,
      });
    } catch (e) {
      setComposerState({ kind: "error", message: errorMessage(e).message });
    }
  }

  async function handleApproveAndSend(draft: GmailSendDraft) {
    if (!draft.approvalId) {
      setComposerState({
        kind: "error",
        message: "Draft is missing an approval id.",
      });
      return;
    }
    setComposerState({ kind: "approving", draft });
    try {
      await api.approvals.decide(draft.approvalId, {
        decision: "grant",
        reason: "Approved from EmailComposer review",
      });
    } catch (e) {
      setComposerState({ kind: "error", message: errorMessage(e).message });
      return;
    }
    setComposerState({ kind: "sending", draft });
    try {
      const sendResult: GmailSendResponse = await api.google.send({
        draftId: draft.id,
        approvalId: draft.approvalId,
      });
      if (sendResult.sent) {
        setComposerState({
          kind: "sent",
          draft: sendResult.draft,
          reason: sendResult.reason,
        });
      } else {
        setComposerState({
          kind: "failed",
          draft: sendResult.draft,
          reason: sendResult.reason,
        });
      }
    } catch (e) {
      setComposerState({ kind: "error", message: errorMessage(e).message });
    }
  }

  async function handleDeny(draft: GmailSendDraft) {
    if (!draft.approvalId) {
      resetForm();
      return;
    }
    try {
      await api.approvals.decide(draft.approvalId, {
        decision: "deny",
        reason: "Denied from EmailComposer review",
      });
    } catch {
      // Swallow — the UX intent is "cancel and clear".
    }
    resetForm();
  }

  function resetForm() {
    setTo("");
    setSubject("");
    setBody("");
    setComposerState({ kind: "idle" });
  }

  const canPrepare =
    conn.canSend &&
    to.trim().length > 0 &&
    body.trim().length > 0 &&
    composerState.kind === "idle";

  return (
    <section className="panel" aria-label="Send email">
      <header className="panel-head">
        <h2>Send email</h2>
        <p className="panel-sub">
          Plain-text Gmail send (ADR-0006). Every send is risk-classified
          high, opens a fresh approval, and is audit-logged. The body
          itself is never written to the audit log.
        </p>
        <ComposerStatusLine conn={conn} />
      </header>

      <form
        className="email-composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (canPrepare) void handlePrepare();
        }}
      >
        <label className="email-row">
          <span className="email-label">From</span>
          <input
            type="email"
            value={conn.fromEmail ?? ""}
            readOnly
            aria-readonly="true"
            placeholder={conn.fromEmail ? undefined : "—"}
            className="email-input email-readonly"
          />
        </label>

        <label className="email-row email-recipient">
          <span className="email-label">To</span>
          <input
            ref={inputRef}
            type="email"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setShowSuggestions(true);
            }}
            onFocus={() => setShowSuggestions(true)}
            onBlur={() => {
              // Defer hide so click on suggestion still fires.
              setTimeout(() => setShowSuggestions(false), 120);
            }}
            placeholder="recipient@example.com"
            className="email-input"
            disabled={!conn.canSend || composerState.kind !== "idle"}
            autoComplete="email"
            required
          />
          {showSuggestions && filteredSuggestions.length > 0 ? (
            <ul className="email-suggestions" role="listbox">
              {filteredSuggestions.slice(0, 6).map((s) => (
                <li key={s.address}>
                  <button
                    type="button"
                    className="email-suggestion"
                    onMouseDown={(e) => {
                      // mousedown so onBlur doesn't fire first.
                      e.preventDefault();
                      setTo(s.address);
                      setShowSuggestions(false);
                      inputRef.current?.focus();
                    }}
                  >
                    <span className="email-suggestion-name">
                      {s.name || s.address}
                    </span>
                    {s.name ? (
                      <span className="email-suggestion-addr muted">
                        {s.address}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </label>

        <label className="email-row">
          <span className="email-label">Subject</span>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="(optional)"
            className="email-input"
            disabled={!conn.canSend || composerState.kind !== "idle"}
          />
        </label>

        <label className="email-row email-body">
          <span className="email-label">Message</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Write a message…"
            className="email-textarea"
            rows={6}
            disabled={!conn.canSend || composerState.kind !== "idle"}
            required
          />
        </label>

        <div className="email-actions">
          <button
            type="submit"
            className="card-action primary"
            disabled={!canPrepare}
          >
            {composerState.kind === "preparing" ? "Preparing…" : "Prepare to send"}
          </button>
        </div>
      </form>

      <ComposerStateBlock
        state={composerState}
        onApprove={handleApproveAndSend}
        onDeny={handleDeny}
        onReset={resetForm}
      />
    </section>
  );
}

interface ComposerConnection {
  canSend: boolean;
  gmailReadEnabled: boolean;
  fromEmail: string | null;
  note: string;
  state: "loading" | "disconnected" | "connected" | "needs-reconsent" | "error";
}

function deriveConnection(
  status: Loadable<GoogleStatusResponse>,
): ComposerConnection {
  if (status.state === "loading") {
    return {
      canSend: false,
      gmailReadEnabled: false,
      fromEmail: null,
      note: "Checking Google connection…",
      state: "loading",
    };
  }
  if (status.state === "error") {
    return {
      canSend: false,
      gmailReadEnabled: false,
      fromEmail: null,
      note: status.message,
      state: "error",
    };
  }
  const s = status.value;
  if (s.state !== "connected") {
    return {
      canSend: false,
      gmailReadEnabled: false,
      fromEmail: null,
      note: "Google is not connected. Connect from the Google panel to enable sending.",
      state: "disconnected",
    };
  }
  const gmailSendSurface = s.surfaces.find((x) => x.id === "gmail-send");
  const gmailReadSurface = s.surfaces.find((x) => x.id === "gmail");
  if (!gmailSendSurface?.enabled) {
    return {
      canSend: false,
      gmailReadEnabled: Boolean(gmailReadSurface?.enabled),
      fromEmail: s.identity?.email ?? null,
      note: "Connected, but gmail.send scope is missing. Disconnect and reconnect to grant it.",
      state: "needs-reconsent",
    };
  }
  return {
    canSend: true,
    gmailReadEnabled: Boolean(gmailReadSurface?.enabled),
    fromEmail: s.identity?.email ?? null,
    note: "Connected with gmail.send. Sends require per-action approval.",
    state: "connected",
  };
}

function ComposerStatusLine({ conn }: { conn: ComposerConnection }) {
  return (
    <div className="panel-controls">
      <span className={conn.canSend ? "muted" : "error"} role="status">
        {conn.note}
      </span>
    </div>
  );
}

function ComposerStateBlock({
  state,
  onApprove,
  onDeny,
  onReset,
}: {
  state: ComposerState;
  onApprove: (draft: GmailSendDraft) => void;
  onDeny: (draft: GmailSendDraft) => void;
  onReset: () => void;
}) {
  if (state.kind === "idle" || state.kind === "preparing") return null;
  if (state.kind === "error") {
    return (
      <div className="prep-result error" role="alert">
        <p>Error: {state.message}</p>
        <button type="button" className="card-action" onClick={onReset}>
          Reset
        </button>
      </div>
    );
  }
  if (state.kind === "prepared") {
    return (
      <div className="prep-result" role="region" aria-label="Send approval review">
        <p className="prep-note">
          Draft prepared. Approval id <code>{state.draft.approvalId?.slice(0, 8)}…</code>
        </p>
        {state.warnings.length > 0 ? (
          <ul className="prep-warnings">
            {state.warnings.map((w) => (
              <li key={w}>⚠ {w}</li>
            ))}
          </ul>
        ) : null}
        <details className="prep-preview" open>
          <summary>Review the message that will be sent</summary>
          <dl className="email-preview">
            <dt>From</dt>
            <dd>{state.draft.from}</dd>
            <dt>To</dt>
            <dd>{state.draft.to}</dd>
            <dt>Subject</dt>
            <dd>{state.draft.subject}</dd>
            <dt>Body ({state.draft.bodyLength} chars)</dt>
            <dd>
              <pre className="email-body-preview">{state.draft.body}</pre>
            </dd>
          </dl>
        </details>
        <div className="email-actions">
          <button
            type="button"
            className="card-action primary"
            onClick={() => onApprove(state.draft)}
          >
            Approve and send
          </button>
          <button
            type="button"
            className="card-action"
            onClick={() => onDeny(state.draft)}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }
  if (state.kind === "approving") {
    return <p className="prep-note">Granting approval…</p>;
  }
  if (state.kind === "sending") {
    return <p className="prep-note">Sending via Gmail…</p>;
  }
  if (state.kind === "sent") {
    return (
      <div className="prep-result" role="status">
        <p className="prep-note success">
          ✓ Sent. {state.reason}
          {state.draft.providerMessageId ? (
            <>
              {" "}
              <code>id={state.draft.providerMessageId}</code>
            </>
          ) : null}
        </p>
        <button type="button" className="card-action" onClick={onReset}>
          Compose another
        </button>
      </div>
    );
  }
  if (state.kind === "failed") {
    return (
      <div className="prep-result error" role="alert">
        <p>{state.reason}</p>
        <button type="button" className="card-action" onClick={onReset}>
          Reset
        </button>
      </div>
    );
  }
  return null;
}

function filterSuggestions(
  data: Loadable<GmailRecipientSuggestionsResponse>,
  query: string,
): GmailRecipientSuggestion[] {
  if (data.state !== "ok" || data.value.state !== "connected") return [];
  const items = data.value.items;
  const q = query.trim().toLowerCase();
  if (q.length === 0) return items.slice(0, 6);
  return items.filter(
    (s) =>
      s.address.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q),
  );
}
