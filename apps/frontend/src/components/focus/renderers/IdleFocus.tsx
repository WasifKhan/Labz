import { useEffect, useRef } from "react";

import { displayClaudeBulletsOnly } from "../../../lib/claudeOutput";
import { WazPresence } from "../../WazPresence";
import { useCommand } from "../../command/context";

/**
 * Idle surface for the Focus Panel.
 *
 * Waz lives in the persistent header above this panel, so the idle
 * body shows either the current-session conversation or, before any
 * messages exist, a large calm presence orb. No helper text, no "ask
 * Waz anything" microcopy — Wasif knows what the panel is.
 */
export function IdleFocus() {
  const { sessionMessages } = useCommand();
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    log.scrollTop = log.scrollHeight;
  }, [sessionMessages]);

  if (sessionMessages.length > 0) {
    return (
      <div className="focus-chat-log" aria-label="Current session conversation">
        <div
          ref={logRef}
          className="focus-chat-log-scroll"
          role="log"
          aria-live="polite"
        >
          {sessionMessages.map((message) => (
            <article
              key={message.id}
              className={`focus-chat-message focus-chat-message-${message.role} focus-chat-message-${message.status}`}
              data-side={message.role === "user" ? "outgoing" : "incoming"}
            >
              <div className="focus-chat-speaker">{message.speaker}</div>
              <p>
                {message.role === "assistant"
                  ? displayClaudeBulletsOnly(message.content)
                  : message.content}
              </p>
            </article>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="focus-idle" aria-hidden="true">
      <WazPresence state="idle" size={280} />
    </div>
  );
}
