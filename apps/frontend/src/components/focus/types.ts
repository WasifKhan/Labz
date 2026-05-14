/**
 * Focus Panel — generic central interaction / viewing surface.
 *
 * Every clickable item across every home-page module dispatches a
 * `FocusSelection` into the focus context. The Focus Panel reads that
 * selection, looks up the matching renderer in the registry, and
 * renders it. The default (null) state shows Waz (presence + chat).
 *
 * NEW MODULES PLUG IN HERE — see docs/product/home-layout.md.
 *
 * The kinds enumerated below are not exhaustive; adding a kind is a
 * single-file change in `registry.tsx` plus the renderer component.
 */

import type {
  ApprovalRequest,
  BankAccount,
  CanonicalJob,
} from "@waz/contracts";

export type FocusKind =
  | "gmail-message"
  | "calendar-event"
  | "drive-file"
  | "job"
  | "bank-account"
  | "approval";

/**
 * Selection envelope dispatched by module rails into the Focus Panel.
 *
 * `payload` is a discriminated optional — modules that already have
 * the full item in hand (e.g. JobsModule has the CanonicalJob) pass
 * it so the focus renderer can render immediately without re-fetching.
 * Modules that only have an id (e.g. Gmail list snippets) pass just
 * the id and let the renderer fetch by id.
 */
export type FocusSelection =
  | { kind: "gmail-message"; id: string }
  | { kind: "calendar-event"; id: string }
  | { kind: "drive-file"; id: string }
  | { kind: "job"; id: string; payload?: CanonicalJob }
  | { kind: "bank-account"; id: string; payload?: BankAccount }
  | { kind: "approval"; id: string; payload?: ApprovalRequest };

/** The active focus, or null when the Focus Panel is in its idle state. */
export type FocusState = FocusSelection | null;
