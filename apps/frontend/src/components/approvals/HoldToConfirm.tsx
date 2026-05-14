import { useEffect, useRef, useState } from "react";

/**
 * Hold-to-confirm button for destructive approvals.
 *
 * High-risk irreversible actions (ADR-0009 §2: gmail.message.delete,
 * calendar.event.delete, calendar.event.modify with non-Wasif
 * attendees, drive.file.delete, drive.permission.modify,
 * contacts.contact.delete) cannot be granted by muscle memory. The
 * operator must press and hold for ~1.5 seconds; releasing the
 * button before the hold completes cancels the action.
 *
 * The button is keyboard-accessible: Space + Enter both start the
 * hold; releasing the key cancels.
 */
export interface HoldToConfirmProps {
  label: string;
  /** Confirm label once the hold completes; defaults to "Granted". */
  confirmedLabel?: string;
  /** Hold duration in ms; defaults to 1500. */
  holdMs?: number;
  onConfirm: () => void;
  disabled?: boolean;
  /** Screen-reader label that describes what will be destroyed. */
  ariaDescription?: string;
}

export function HoldToConfirm({
  label,
  confirmedLabel = "Granted",
  holdMs = 1500,
  onConfirm,
  disabled,
  ariaDescription,
}: HoldToConfirmProps) {
  const [progress, setProgress] = useState(0); // 0..1
  const [confirmed, setConfirmed] = useState(false);
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    return () => stopHold();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopHold() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    startedAtRef.current = null;
    setProgress(0);
  }

  function tick(now: number) {
    if (startedAtRef.current === null) return;
    const elapsed = now - startedAtRef.current;
    const next = Math.min(1, elapsed / holdMs);
    setProgress(next);
    if (next >= 1) {
      stopHold();
      setConfirmed(true);
      onConfirm();
      return;
    }
    rafRef.current = requestAnimationFrame(tick);
  }

  function beginHold() {
    if (disabled || confirmed) return;
    if (startedAtRef.current !== null) return;
    startedAtRef.current = performance.now();
    rafRef.current = requestAnimationFrame(tick);
  }

  function cancelHold() {
    if (startedAtRef.current === null) return;
    stopHold();
  }

  // Tab-index 0 by default; the parent card never autofocuses this button.
  return (
    <button
      type="button"
      className={`hold-confirm ${confirmed ? "hold-confirm-done" : ""}`}
      disabled={disabled || confirmed}
      aria-label={`${label}. Hold to confirm destructive action.`}
      aria-description={ariaDescription}
      onMouseDown={beginHold}
      onMouseUp={cancelHold}
      onMouseLeave={cancelHold}
      onTouchStart={(e) => {
        e.preventDefault();
        beginHold();
      }}
      onTouchEnd={cancelHold}
      onTouchCancel={cancelHold}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          beginHold();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          cancelHold();
        }
      }}
      onBlur={cancelHold}
    >
      <span
        className="hold-confirm-fill"
        style={{ transform: `scaleX(${progress})` }}
        aria-hidden="true"
      />
      <span className="hold-confirm-label">
        {confirmed ? confirmedLabel : label}
        {progress > 0 && !confirmed ? (
          <span className="hold-confirm-hint">
            {" "}
            · hold ({Math.round((1 - progress) * (holdMs / 1000))}s)
          </span>
        ) : null}
      </span>
    </button>
  );
}
