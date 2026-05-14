import type { Reversibility, RiskClass } from "@waz/contracts";

/**
 * Permission / risk-classification scaffolding.
 *
 * Contract (docs/risk-model/action-risk-classification.md and root
 * CLAUDE.md §5):
 *   - Every action is risk-classified before execution.
 *   - Unclassified actions never run.
 *   - High-risk actions ALWAYS require fresh per-action approval.
 *   - Standing approvals are limited to medium-risk classes.
 *
 * Foundation slice:
 *   - Single principal: Wasif. No multi-user logic.
 *   - Action catalog is small and declared statically below. New
 *     actions must be added here BEFORE any code path can execute
 *     them — that is the invariant.
 *
 * FUTURE: when integrations are authorized, each integration spec
 * (docs/integrations/<name>.md) extends this catalog with its own
 * action ids and risk classes. The runtime's Identity / Permissioning
 * agent owns this module long-term — this file is the backend-side
 * adapter only.
 */

export type Principal =
  /** The local user, currently the only principal. */
  | { kind: "user"; id: "wasif" }
  /** An internal subsystem acting on Waz's behalf (e.g. background worker). */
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

/**
 * Static action catalog for the foundation slice. Each action a route
 * or service can execute MUST appear here. Unknown ids throw — this
 * is intentional (root CLAUDE.md §5.2: unclassified actions don't run).
 */
const CATALOG: Record<string, ActionDescriptor> = {
  "waz.chat.test": {
    actionClass: "waz.chat.test",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Send a prompt to the foundation-test LLM provider. No tools, " +
      "no external actions, no account access.",
    requiresFreshApproval: false,
  },
  "waz.approvals.list": {
    actionClass: "waz.approvals.list",
    riskClass: "low",
    reversibility: "reversible",
    description: "List pending approval requests.",
    requiresFreshApproval: false,
  },
  "waz.approvals.decide": {
    actionClass: "waz.approvals.decide",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Grant or deny a pending approval request. The decision itself " +
      "is recorded; the downstream action is what it gates.",
    requiresFreshApproval: false,
  },
  "waz.audit.read": {
    actionClass: "waz.audit.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read entries from the audit log.",
    requiresFreshApproval: false,
  },
  "waz.integrations.list": {
    actionClass: "waz.integrations.list",
    riskClass: "low",
    reversibility: "reversible",
    description: "List integration descriptors and their authorization state.",
    requiresFreshApproval: false,
  },
  // Google read-only foundation surfaces (ADR-0004).
  "google.oauth.connect": {
    actionClass: "google.oauth.connect",
    riskClass: "low",
    reversibility: "reversible",
    description: "Issue a Google OAuth consent URL.",
    requiresFreshApproval: false,
  },
  "google.oauth.callback": {
    actionClass: "google.oauth.callback",
    riskClass: "low",
    reversibility: "reversible",
    description: "Exchange a Google OAuth authorization code for tokens.",
    requiresFreshApproval: false,
  },
  "google.oauth.disconnect": {
    actionClass: "google.oauth.disconnect",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Delete the locally-stored Google tokens and best-effort revoke them upstream.",
    requiresFreshApproval: false,
  },
  "google.identity.read": {
    actionClass: "google.identity.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the connected Google account's email and display name.",
    requiresFreshApproval: false,
  },
  "google.gmail.snippet.read": {
    actionClass: "google.gmail.snippet.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List the most recent Gmail inbox messages as minimised snippets.",
    requiresFreshApproval: false,
  },
  "google.gmail.suggest.recipients": {
    actionClass: "google.gmail.suggest.recipients",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Derive unique sender addresses from the connected Gmail account's " +
      "recent inbox to power the compose-recipient autocomplete. Uses the " +
      "existing gmail.readonly scope; no Contacts scope is required.",
    requiresFreshApproval: false,
  },
  "google.gmail.send.prepare": {
    actionClass: "google.gmail.send.prepare",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Validate a plain-text Gmail send (recipient, subject, body) and " +
      "open an approval. Never touches Gmail; the prepared draft only " +
      "lives in this process until the approval is granted.",
    requiresFreshApproval: false,
  },
  "google.gmail.send.execute": {
    actionClass: "google.gmail.send.execute",
    riskClass: "high",
    reversibility: "irreversible",
    description:
      "Send a previously-prepared plain-text Gmail message from the " +
      "connected account. ADR-0006 authorizes this surface; approval is " +
      "fresh per send — standing approvals are not allowed.",
    requiresFreshApproval: true,
  },
  "google.calendar.snippet.read": {
    actionClass: "google.calendar.snippet.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List upcoming events on the primary Google Calendar as minimised snippets.",
    requiresFreshApproval: false,
  },
  "google.drive.snippet.read": {
    actionClass: "google.drive.snippet.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List the most recently modified Drive files as minimised metadata snippets.",
    requiresFreshApproval: false,
  },
  // Job-boards read-only foundation surfaces (ADR-0005, fixture-first).
  "jobs.providers.status": {
    actionClass: "jobs.providers.status",
    riskClass: "low",
    reversibility: "reversible",
    description: "Describe per-provider job-board readiness (fixture vs live).",
    requiresFreshApproval: false,
  },
  "jobs.listings.read": {
    actionClass: "jobs.listings.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read public job listings via a registered job-board provider " +
      "(Greenhouse / Lever / Ashby). Fixture-first; live mode only hits " +
      "publicly-documented job-board APIs intended for embedding.",
    requiresFreshApproval: false,
  },
  "jobs.detail.read": {
    actionClass: "jobs.detail.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read a single public job posting's detail payload.",
    requiresFreshApproval: false,
  },
  "jobs.application.prepare": {
    actionClass: "jobs.application.prepare",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a local-only application package for a job (no third-party calls). " +
      "Subsequent submission is gated by a fresh approval and never executes " +
      "a real third-party POST in this slice.",
    requiresFreshApproval: false,
  },
  "jobs.candidate.assemble": {
    actionClass: "jobs.candidate.assemble",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Assemble a candidate package for review: resolve job detail, pull " +
      "the configured Wasif profile, and best-effort detect resume files " +
      "via the read-only Drive metadata scope. No third-party writes.",
    requiresFreshApproval: false,
  },
  "jobs.application.submit": {
    actionClass: "jobs.application.submit",
    riskClass: "high",
    reversibility: "irreversible",
    description:
      "Submit a prepared application to a third-party job board. Per root " +
      "CLAUDE.md §12 this remains blocked: the backend issues an approval " +
      "and, on grant, records a 'submission-deferred' stub instead of sending.",
    requiresFreshApproval: true,
  },
  // Banking read-only foundation surfaces (ADR-0008, CIBC via Plaid).
  // NOTE: No money-movement action classes are registered here.
  // Adding one is a §12 boundary crossing: a new ADR + approval-gated
  // route is required first. Do not paste a `banking.transfer.*` entry
  // into this catalog as a shortcut.
  "banking.providers.health": {
    actionClass: "banking.providers.health",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Describe banking-provider readiness without making a paid API call.",
    requiresFreshApproval: false,
  },
  "banking.accounts.read": {
    actionClass: "banking.accounts.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List linked bank accounts (institution, name, mask, currency). " +
      "Read-only; never returns raw account numbers.",
    requiresFreshApproval: false,
  },
  "banking.balances.read": {
    actionClass: "banking.balances.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read current available/current balances and (for credit accounts) " +
      "limit + outstanding debt. Read-only.",
    requiresFreshApproval: false,
  },
  "banking.transactions.read.recent": {
    actionClass: "banking.transactions.read.recent",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read recent transactions across linked accounts within a configured " +
      "lookback window. Read-only; minimised to name + amount + date + category.",
    requiresFreshApproval: false,
  },
  "banking.summary.read": {
    actionClass: "banking.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a homepage banking summary (primary debit balance, primary " +
      "credit card debt + limit, recent-purchases total). Read-only.",
    requiresFreshApproval: false,
  },
};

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

export type AuthorizationOutcome =
  | { decision: "allow"; action: ActionDescriptor }
  | { decision: "deny"; action: ActionDescriptor; reason: string }
  | { decision: "require-approval"; action: ActionDescriptor; reason: string };

/**
 * Decide whether the principal may execute the action.
 *
 * Foundation slice rules:
 *   - Low-risk: allow.
 *   - Medium-risk: require-approval (no standing approvals yet).
 *   - High-risk: require-approval, ALWAYS.
 *   - Subsystem principals follow the same rules as the user; they
 *     cannot bypass approval just because they are internal.
 */
export function authorize(
  principal: Principal,
  actionClass: string,
): AuthorizationOutcome {
  const action = describeAction(actionClass);

  // Foundation slice: no integration is authorized, so any action
  // class that would touch external state is blocked at the route
  // level too. The classification logic still runs to keep the seam
  // honest and to populate audit entries with the right metadata.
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
