import type { ActionDescriptor } from "./_types.js";

export const PHONE_CATALOG: Record<string, ActionDescriptor> = {
  // Phone surfaces (permissioned reads + outbound SMS).
  "phone.status.read": {
    actionClass: "phone.status.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the configured phone provider's connection state.",
    requiresFreshApproval: false,
  },
  "phone.summary.read": {
    actionClass: "phone.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a compact phone summary (unread count, last message preview, " +
      "battery / DND, coarse location). Read-only.",
    requiresFreshApproval: false,
  },
  "phone.messages.read": {
    actionClass: "phone.messages.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List recent SMS / MMS messages with body previews truncated to a " +
      "fixed cap. Audit metadata records counts only, never message bodies.",
    requiresFreshApproval: false,
  },
  "phone.location.read": {
    actionClass: "phone.location.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read a coarse location snapshot from the phone provider. Precise " +
      "coordinates require an explicit user share — never inferred.",
    requiresFreshApproval: false,
  },
  "phone.apps.read": {
    actionClass: "phone.apps.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List installed-app metadata where the platform exposes it. " +
      "Read-only and minimised to id / name / category / last-opened.",
    requiresFreshApproval: false,
  },
  "phone.device.read": {
    actionClass: "phone.device.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read device status metadata (model, OS, battery, connectivity, DND).",
    requiresFreshApproval: false,
  },
  "phone.message.send": {
    // Classified low-risk because the route handler treats Wasif's
    // explicit UI click as the consent record (same rationale as the
    // ADR-0010 / ADR-0017 jobs.application.* carve-out). Until live
    // SMS is authorised, every send is also gated by the mock /
    // twilio provider, which returns `state: "blocked"` for the
    // unauthorised real-wire path. The audit entry records
    // recipient (masked) + body length + outcome — never the body.
    actionClass: "phone.message.send",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Send an outbound SMS/MMS via the configured provider. Always tied " +
      "to an explicit UI click; the audit entry records recipient (masked) " +
      "and body length, never the body text.",
    requiresFreshApproval: false,
  },
};
