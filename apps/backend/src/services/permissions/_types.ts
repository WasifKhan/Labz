import type { Reversibility, RiskClass } from "@labz/contracts";

export type Principal =
  /** The local user, currently the only principal. */
  | { kind: "user"; id: "labeeb" }
  /** An internal subsystem acting on Labz's behalf (e.g. background worker). */
  | { kind: "subsystem"; id: string };

export interface ActionDescriptor {
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  /** Human-readable description. Shown in approval prompts when applicable. */
  description: string;
  /** Whether a per-action approval is required regardless of standing approvals. */
  requiresFreshApproval: boolean;
}

export type AuthorizationOutcome =
  | { decision: "allow"; action: ActionDescriptor }
  | { decision: "deny"; action: ActionDescriptor; reason: string }
  | { decision: "require-approval"; action: ActionDescriptor; reason: string };

/**
 * Options for `assertAllow`. Each variant matches one of the historical
 * `private allow()` helpers — see the comment block on `assertAllow`
 * itself in `core.ts` for the per-variant semantics.
 */
export type AssertAllowOptions =
  | {
      onNonAllow: "forbidden-on-deny";
      messageStyle: "plain";
    }
  | {
      onNonAllow: "forbidden-on-non-allow";
      messageStyle: "reason-with-details";
      /** Fallback message when `outcome.reason` is absent. */
      fallbackMessage?: string;
    }
  | {
      onNonAllow: "service-unavailable-on-non-allow";
      messageStyle: "reason-with-details";
      fallbackMessage?: string;
    }
  | {
      onNonAllow: "service-unavailable-on-non-allow";
      messageStyle: "prefix-with-details";
      /** Fixed message; receives no template substitution. */
      prefix: string;
    };
