import { useEffect, useRef, type ReactNode } from "react";
import type {
  Adr0009ActionClass,
  Adr0009ApprovalView,
} from "./approvalRegistry";
import { HoldToConfirm } from "./HoldToConfirm";

/**
 * Shared chrome for every ADR-0009 approval card.
 *
 * Renders the action class, risk class, irreversibility badge,
 * intent + target, and the grant / deny buttons. The body slot is
 * filled by the per-action card with the real mutation preview.
 *
 * Destructive actions get:
 *   - distinct visual treatment (red border + icon),
 *   - an "Irreversible" badge,
 *   - a hold-to-confirm Grant button,
 *   - a fresh-approval pill noting single-use,
 *   - an explicit destruction summary line.
 *
 * The grant button is never autofocused on a destructive card.
 * Screen readers announce the action class + risk tier on mount via
 * `role="region"` + the `aria-label` carrying the human-readable
 * intent.
 */
export interface BaseApprovalCardProps {
  approval: Adr0009ApprovalView;
  /** Card body — the per-action mutation preview. */
  children: ReactNode;
  /**
   * Set on irreversible / external-share actions to emphasize the
   * card with a destructive border, icon, and hold-to-confirm grant
   * button. Defaults to false (normal med-risk card).
   */
  destructive?: boolean;
  /**
   * Visual variant — "external" applies to drive.permission.modify
   * (data leaving Wasif's account) and gets its own visual
   * treatment distinct from "destructive" (deletion).
   */
  variant?: "default" | "destructive" | "external";
  /**
   * Single line summarising "what will be destroyed" or "what will
   * be shared externally". Becomes the destruction-summary slot.
   */
  destructionSummary?: string;
  /** Invoked when operator grants the approval. */
  onGrant: (approval: Adr0009ApprovalView) => void;
  /** Invoked when operator denies the approval. */
  onDeny: (approval: Adr0009ApprovalView) => void;
  /** Disabled while a decision is in flight. */
  busy?: boolean;
}

export function BaseApprovalCard({
  approval,
  children,
  destructive,
  variant,
  destructionSummary,
  onGrant,
  onDeny,
  busy,
}: BaseApprovalCardProps) {
  const effectiveVariant: "default" | "destructive" | "external" =
    variant ?? (destructive ? "destructive" : "default");
  const isDestructive = effectiveVariant === "destructive";
  const isExternal = effectiveVariant === "external";

  // Cards announce the action class + risk tier when they mount, so
  // assistive tech operators hear the risk read before the body.
  const announceRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (!announceRef.current) return;
    announceRef.current.focus({ preventScroll: true });
  }, [approval.id]);

  return (
    <article
      className={`approval-card approval-card-${effectiveVariant} ${
        approval.requiresFreshApproval ? "approval-card-fresh" : ""
      }`}
      role="region"
      aria-label={`${humanActionClass(approval.actionClass)} — ${approval.intent}`}
      data-action-class={approval.actionClass}
    >
      <header className="approval-card-head">
        <div className="approval-card-head-row">
          <h3 className="approval-card-title">
            {humanActionClass(approval.actionClass)}
            {isDestructive ? <DestructiveGlyph /> : null}
            {isExternal ? <ExternalGlyph /> : null}
          </h3>
          <div className="approval-card-pills">
            <span
              className={`approval-pill approval-risk-${approval.riskClass}`}
              aria-label={`Risk class ${approval.riskClass}`}
            >
              {approval.riskClass.toUpperCase()}
            </span>
            {approval.reversibility === "irreversible" ? (
              <span
                className="approval-pill approval-pill-irreversible"
                aria-label="Irreversible"
              >
                IRREVERSIBLE
              </span>
            ) : null}
            {approval.requiresFreshApproval ? (
              <span
                className="approval-pill approval-pill-fresh"
                aria-label="Fresh single-use approval required"
                title="Single-use approval. Cannot be re-granted from history."
              >
                FRESH · SINGLE-USE
              </span>
            ) : null}
          </div>
        </div>
        <p
          className="approval-card-intent"
          ref={announceRef}
          tabIndex={-1}
        >
          {approval.intent}
        </p>
        <p className="approval-card-meta muted">
          <span>Target: {approval.target}</span>
          <span> · Approval <code>{approval.id.slice(0, 8)}…</code></span>
        </p>
      </header>

      {destructionSummary ? (
        <p
          className="approval-destruction-summary"
          role="alert"
          aria-label={
            isExternal
              ? `Data being shared externally: ${destructionSummary}`
              : `What will be destroyed: ${destructionSummary}`
          }
        >
          {isExternal ? "External share: " : "Will destroy: "}
          <strong>{destructionSummary}</strong>
        </p>
      ) : null}

      <div className="approval-card-body">{children}</div>

      <footer className="approval-card-foot">
        <button
          type="button"
          className="approval-deny"
          onClick={() => onDeny(approval)}
          disabled={busy}
        >
          Deny
        </button>
        {isDestructive ? (
          <HoldToConfirm
            label="Hold to grant"
            confirmedLabel="Granting…"
            ariaDescription={destructionSummary ?? approval.intent}
            disabled={busy}
            onConfirm={() => onGrant(approval)}
          />
        ) : isExternal ? (
          <HoldToConfirm
            label="Hold to share externally"
            confirmedLabel="Granting…"
            holdMs={2000}
            ariaDescription={destructionSummary ?? approval.intent}
            disabled={busy}
            onConfirm={() => onGrant(approval)}
          />
        ) : (
          // Med-risk reversible: regular grant button, but NOT autofocused.
          <button
            type="button"
            className="approval-grant"
            onClick={() => onGrant(approval)}
            disabled={busy}
          >
            Grant
          </button>
        )}
      </footer>
    </article>
  );
}

/* ----- glyphs --------------------------------------------------------- */

function DestructiveGlyph() {
  return (
    <span className="approval-glyph approval-glyph-destructive" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M12 2 L22 20 L2 20 Z" />
        <path d="M12 9 L12 14" />
        <circle cx="12" cy="17" r="0.8" fill="currentColor" />
      </svg>
    </span>
  );
}

function ExternalGlyph() {
  return (
    <span className="approval-glyph approval-glyph-external" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M14 4h6v6" />
        <path d="M10 14 L20 4" />
        <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
      </svg>
    </span>
  );
}

/* ----- helpers -------------------------------------------------------- */

const HUMAN_LABELS: Record<Adr0009ActionClass, string> = {
  "google.gmail.draft.create": "Create Gmail draft",
  "google.gmail.message.modify-labels": "Modify Gmail labels",
  "google.gmail.message.trash": "Trash Gmail message",
  "google.gmail.message.delete": "Permanently delete Gmail message",
  "google.calendar.event.create": "Create calendar event",
  "google.calendar.event.modify": "Modify calendar event",
  "google.calendar.event.modify.shared": "Modify calendar event (shared with others)",
  "google.calendar.event.delete": "Delete calendar event",
  "google.drive.file.create": "Create Drive file",
  "google.drive.file.update-content": "Update Drive file content",
  "google.drive.file.rename": "Rename Drive file",
  "google.drive.file.move": "Move Drive file",
  "google.drive.file.delete": "Delete Drive file",
  "google.drive.permission.modify": "Modify Drive sharing",
  "google.docs.document.modify": "Modify Doc",
  "google.contacts.contact.create": "Create contact",
  "google.contacts.contact.modify": "Modify contact",
  "google.contacts.contact.delete": "Delete contact",
};

function humanActionClass(cls: Adr0009ActionClass): string {
  return HUMAN_LABELS[cls] ?? cls;
}
