import type { ActionDescriptor } from "./_types.js";

export const HEALTH_CATALOG: Record<string, ActionDescriptor> = {
  // Health surfaces (sensitive, read-only).
  "health.status.read": {
    actionClass: "health.status.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the configured health provider's connection state.",
    requiresFreshApproval: false,
  },
  "health.summary.read": {
    actionClass: "health.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a compact health summary (latest HR, sleep, activity). " +
      "Read-only; the response carries metric values without medical claims.",
    requiresFreshApproval: false,
  },
  "health.sleep.read": {
    actionClass: "health.sleep.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read recent sleep sessions and per-stage breakdown.",
    requiresFreshApproval: false,
  },
  "health.heart-rate.read": {
    actionClass: "health.heart-rate.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read recent heart-rate samples and resting / HRV metrics.",
    requiresFreshApproval: false,
  },
  "health.activity.read": {
    actionClass: "health.activity.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read step / distance / active-energy summaries.",
    requiresFreshApproval: false,
  },
  "health.workouts.read": {
    actionClass: "health.workouts.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read recent workout summaries.",
    requiresFreshApproval: false,
  },
};
