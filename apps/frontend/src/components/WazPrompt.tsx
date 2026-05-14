import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { ChatResponse } from "@waz/contracts";

import { api, errorMessage } from "../lib/api";
import type { WazState } from "./WazPresence";

export interface WazPromptProps {
  onStateChange: (next: WazState) => void;
  /** When true, the input is disabled (e.g. backend known-down). */
  disabled?: boolean;
}

type Reply =
  | { kind: "none" }
  | { kind: "ok"; value: ChatResponse }
  | { kind: "error"; message: string; code?: string };

export function WazPrompt({ onStateChange, disabled }: WazPromptProps) {
  const [prompt, setPrompt] = useState("");
  const [reply, setReply] = useState<Reply>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const settleTimer = useRef<number | null>(null);

  function scheduleReturnToIdle(ms = 4000) {
    if (settleTimer.current) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      onStateChange("idle");
    }, ms);
  }

  async function submit(): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setReply({ kind: "none" });
    onStateChange("thinking");
    try {
      const value = await api.chat({ prompt: trimmed });
      setReply({ kind: "ok", value });
      onStateChange("speaking");
      scheduleReturnToIdle();
    } catch (e) {
      const { message, code } = errorMessage(e);
      setReply({ kind: "error", message, code });
      onStateChange("error");
      scheduleReturnToIdle(6000);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    void submit();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // Enter submits, Shift+Enter inserts newline.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <div className="waz-prompt">
      <form onSubmit={onSubmit} aria-label="Ask Waz">
        <label htmlFor="waz-prompt-input" className="waz-prompt-label">
          Speak to Waz
        </label>
        <div className="waz-prompt-row">
          <textarea
            id="waz-prompt-input"
            className="waz-prompt-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask Waz anything…"
            rows={1}
            disabled={busy || disabled}
            aria-describedby="waz-prompt-hint"
          />
          <button
            type="submit"
            className="waz-prompt-submit"
            disabled={busy || disabled || prompt.trim().length === 0}
            aria-busy={busy}
          >
            {busy ? "Thinking…" : "Send"}
          </button>
        </div>
        <p id="waz-prompt-hint" className="waz-prompt-hint">
          Press Enter to send · audit-logged via <code>/api/chat</code>.
        </p>
      </form>

      <WazReply reply={reply} />
    </div>
  );
}

function WazReply({ reply }: { reply: Reply }) {
  if (reply.kind === "none") return null;
  if (reply.kind === "error") {
    return (
      <div className="waz-reply waz-reply-error" role="alert">
        <span className="waz-reply-tag">error{reply.code ? ` · ${reply.code}` : ""}</span>
        <p>{reply.message}</p>
      </div>
    );
  }
  const { value } = reply;
  return (
    <div className="waz-reply" role="status" aria-live="polite">
      <span className="waz-reply-tag">
        {value.model} · {value.latencyMs}ms · audit {value.auditId.slice(0, 8)}
      </span>
      <p>{value.content}</p>
    </div>
  );
}
