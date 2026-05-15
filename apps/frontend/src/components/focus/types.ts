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
  SocialPlatform,
} from "@waz/contracts";

export type FocusKind =
  | "gmail-message"
  | "calendar-event"
  | "drive-file"
  | "drive-browse"
  | "job"
  | "jobs-history"
  | "bank-account"
  | "approval"
  | "profile"
  | "phone"
  | "health"
  | "social";

/**
 * Selection envelope dispatched by module rails into the Focus Panel.
 *
 * `payload` is a discriminated optional — modules that already have
 * the full item in hand (e.g. JobsModule has the CanonicalJob) pass
 * it so the focus renderer can render immediately without re-fetching.
 * Modules that only have an id (e.g. Gmail list snippets) pass just
 * the id and let the renderer fetch by id.
 *
 * The `profile` kind is the single, well-known entry point for
 * Wasif's personal-profile detail surface. Only one such selection
 * exists at a time, so the id is fixed (`wasif`) and there is no
 * payload — the renderer reads from `/api/status` + `/api/google/status`.
 */
export type FocusSelection =
  | { kind: "gmail-message"; id: string }
  | { kind: "calendar-event"; id: string }
  | { kind: "drive-file"; id: string }
  | { kind: "drive-browse"; id: string }
  | { kind: "job"; id: string; payload?: CanonicalJob }
  | { kind: "jobs-history"; id: string }
  | { kind: "bank-account"; id: string; payload?: BankAccount }
  | { kind: "approval"; id: string; payload?: ApprovalRequest }
  | { kind: "profile"; id: string }
  | { kind: "phone"; id: string }
  | { kind: "health"; id: string }
  | { kind: "social"; id: string; payload?: { platform: SocialPlatform } };

/** The active focus, or null when the Focus Panel is in its idle state. */
export type FocusState = FocusSelection | null;
