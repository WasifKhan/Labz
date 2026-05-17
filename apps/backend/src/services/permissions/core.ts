import type { AuditEntry, AuditOutcome } from "@waz/contracts";

import {
  ForbiddenError,
  ServiceUnavailableError,
} from "../../errors.js";

import type { AuditLog } from "../audit.js";

import type {
  ActionDescriptor,
  AssertAllowOptions,
  AuthorizationOutcome,
  Principal,
} from "./_types.js";
import { BANKING_CATALOG } from "./catalog-banking.js";
import { GOOGLE_CATALOG } from "./catalog-google.js";
import { HEALTH_CATALOG } from "./catalog-health.js";
import { JOBS_CATALOG } from "./catalog-jobs.js";
import { PHONE_CATALOG } from "./catalog-phone.js";
import { PREFERENCES_CATALOG } from "./catalog-preferences.js";
import { SOCIAL_CATALOG } from "./catalog-social.js";
import { WAZ_CATALOG } from "./catalog-waz.js";
import { WEATHER_CATALOG } from "./catalog-weather.js";

/**
 * Permission / risk-classification.
 *
 * Contract (docs/risk-model/action-risk-classification.md and root
 * CLAUDE.md §5):
 *   - Every action is risk-classified before execution.
 *   - Unclassified actions never run.
 *   - High-risk actions ALWAYS require fresh per-action approval.
 *   - Standing approvals are limited to medium-risk classes.
 *
 * Current shape:
 *   - Single principal: Wasif (ADR-0007). No multi-user logic.
 *   - Action catalog is declared statically below. New actions MUST
 *     be added here BEFORE any code path can execute them — that is
 *     the invariant.
 *   - Each ADR that authorizes a surface extends this catalog; the
 *     scoped `apps/backend/CLAUDE.md` enumerates the authorized
 *     OpenAI consumers as a separate Hard Rule.
 *
 * When the runtime becomes its own process, this module is the seam
 * the runtime's Identity / Permissioning agent takes over; today the
 * backend-side `authorize()` IS that agent's enforcement point.
 */

/**
 * Static action catalog. Each action a route or service can execute
 * MUST appear here. Unknown ids throw — this is intentional (root
 * CLAUDE.md §5.2: unclassified actions don't run).
 *
 * The catalog is composed of per-domain modules; the spread below is
 * the only place duplicate keys would silently override each other.
 * The duplicate-key invariant check below runs once at module load.
 */
const CATALOG: Record<string, ActionDescriptor> = {
  ...WAZ_CATALOG,
  ...WEATHER_CATALOG,
  ...GOOGLE_CATALOG,
  ...JOBS_CATALOG,
  ...BANKING_CATALOG,
  ...PHONE_CATALOG,
  ...HEALTH_CATALOG,
  ...SOCIAL_CATALOG,
  ...PREFERENCES_CATALOG,
};

// One-time invariant check: spreading per-domain catalogs into one
// object lets a duplicate key in two catalogs silently win on whichever
// catalog comes last. Sum the per-catalog sizes and require it matches
// the composed object — any overlap drops the count below the sum and
// throws here, at module load.
(() => {
  const perDomainTotal =
    Object.keys(WAZ_CATALOG).length +
    Object.keys(WEATHER_CATALOG).length +
    Object.keys(GOOGLE_CATALOG).length +
    Object.keys(JOBS_CATALOG).length +
    Object.keys(BANKING_CATALOG).length +
    Object.keys(PHONE_CATALOG).length +
    Object.keys(HEALTH_CATALOG).length +
    Object.keys(SOCIAL_CATALOG).length +
    Object.keys(PREFERENCES_CATALOG).length;
  const composedTotal = Object.keys(CATALOG).length;
  if (composedTotal !== perDomainTotal) {
    throw new Error(
      `permissions catalog: duplicate action key across per-domain ` +
        `catalogs (per-domain sum=${perDomainTotal}, composed=${composedTotal}).`,
    );
  }
})();

export function describeAction(actionClass: string): ActionDescriptor {
  const a = CATALOG[actionClass];
  if (!a) {
    throw new Error(
      `Unknown action class "${actionClass}". Add it to the catalog ` +
        `in services/permissions.ts before invoking it (root CLAUDE.md §5.2).`,
    );
  }
  return a;
}

/**
 * Decide whether the principal may execute the action.
 *
 * Rules:
 *   - Low-risk: allow.
 *   - Medium-risk: require-approval (no standing approvals yet —
 *     deferred until ADR-0029).
 *   - High-risk: require-approval, ALWAYS.
 *   - Subsystem principals follow the same rules as the user; they
 *     cannot bypass approval just because they are internal.
 *
 * Each authorized integration has its own ADR carve-out — e.g.
 * `jobs.application.apply` is treated as low-risk under ADR-0010 even
 * though it produces external state, because the operator's apply
 * click IS the consent record.
 */
export function authorize(
  principal: Principal,
  actionClass: string,
): AuthorizationOutcome {
  const action = describeAction(actionClass);

  if (action.riskClass === "low" && !action.requiresFreshApproval) {
    return { decision: "allow", action };
  }
  if (principal.kind === "subsystem") {
    return {
      decision: "deny",
      action,
      reason: "Subsystems cannot self-approve; route via the approvals API.",
    };
  }
  return {
    decision: "require-approval",
    action,
    reason: `Action "${action.actionClass}" is ${action.riskClass}-risk and requires a fresh approval.`,
  };
}

/**
 * Shared permission guard for service-layer call sites. Replaces the
 * 8 nearly-identical `private allow(actionClass)` methods that used
 * to live on each top-level service. Each variant preserved a
 * slightly different thrown-class / message shape; the options here
 * capture those differences so every call site keeps its exact
 * behavior.
 *
 * `onNonAllow`:
 *   - `"forbidden-on-deny"` — throw `ForbiddenError` only when
 *     `decision === "deny"`. `require-approval` flows through
 *     silently because the service handles approvals downstream
 *     (banking, gmail-send, jobs).
 *   - `"forbidden-on-non-allow"` — throw `ForbiddenError` whenever
 *     `decision !== "allow"` (health, social, phone).
 *   - `"service-unavailable-on-non-allow"` — throw
 *     `ServiceUnavailableError` whenever `decision !== "allow"`
 *     (preferences, weather).
 *
 * `messageStyle`:
 *   - `"plain"` — `Action "<actionClass>" denied: <reason>`
 *     (banking, gmail-send, jobs).
 *   - `"reason-with-details"` — pass `outcome.reason` (or a fallback)
 *     as the message and include `{ actionClass, decision }` as the
 *     error details (health, social, phone, weather).
 *   - `"prefix-with-details"` — pass `prefix` as the message and
 *     include `{ actionClass, decision }` as the error details
 *     (preferences uses this with a fixed prefix string).
 */
export function assertAllow(
  actionClass: string,
  opts: AssertAllowOptions,
): void {
  const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);

  // "forbidden-on-deny" only fires on hard deny; require-approval is
  // tolerated (the caller handles approval downstream).
  if (opts.onNonAllow === "forbidden-on-deny") {
    if (outcome.decision === "deny") {
      throw new ForbiddenError(
        `Action "${actionClass}" denied: ${outcome.reason}`,
      );
    }
    return;
  }

  // All other variants throw on every non-allow decision.
  if (outcome.decision === "allow") return;

  const details = { actionClass, decision: outcome.decision };

  if (opts.onNonAllow === "forbidden-on-non-allow") {
    const message =
      ("reason" in outcome ? outcome.reason : null) ??
      opts.fallbackMessage ??
      "Action denied.";
    throw new ForbiddenError(message, details);
  }

  if (opts.messageStyle === "prefix-with-details") {
    throw new ServiceUnavailableError(opts.prefix, details);
  }

  const message =
    ("reason" in outcome ? outcome.reason : null) ??
    opts.fallbackMessage ??
    "Action denied.";
  throw new ServiceUnavailableError(message, details);
}

/**
 * Append an audit entry with `riskClass` and `reversibility`
 * derived from the action catalog. Replaces the boilerplate of
 * repeating those two fields at every `audit.append()` call site —
 * which means a catalog change can never silently desync from an
 * audit emitter.
 *
 * Use for sites where `actionClass` is a registered catalog entry.
 * Sites that emit a derived action class (e.g. `<action>.prepare`,
 * `<action>.execute`) keep using `audit.append()` directly with the
 * parent descriptor's classification.
 */
export function auditAction(
  audit: AuditLog,
  input: {
    actor: string;
    actionClass: string;
    target: string;
    outcome: AuditOutcome;
    approvalId?: string;
    detail?: Record<string, unknown>;
  },
): AuditEntry {
  const action = describeAction(input.actionClass);
  return audit.append({
    actor: input.actor,
    actionClass: input.actionClass,
    riskClass: action.riskClass,
    reversibility: action.reversibility,
    target: input.target,
    outcome: input.outcome,
    approvalId: input.approvalId,
    detail: input.detail,
  });
}
