import type { ActionDescriptor } from "./_types.js";

export const BANKING_CATALOG: Record<string, ActionDescriptor> = {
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
