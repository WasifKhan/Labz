import type { ActionDescriptor } from "./_types.js";

export const PREFERENCES_CATALOG: Record<string, ActionDescriptor> = {
  // Durable user-preferences store (ADR-0015). Single-user, local-only
  // state that never reaches an external system. The act of issuing
  // the write is Labeeb's authorisation. Audit-logged on every call.
  "preferences.read": {
    actionClass: "preferences.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read durable user preferences (display name, comp floor, signoff, …) " +
      "from the local SQLite store.",
    requiresFreshApproval: false,
  },
  "preferences.write": {
    actionClass: "preferences.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Upsert a durable user-preference row. Last write wins. Audit-logged " +
      "with key, source, and value-type metadata — never the value itself.",
    requiresFreshApproval: false,
  },
  "preferences.delete": {
    actionClass: "preferences.delete",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Delete a durable user-preference row. Idempotent; audit entry " +
      "records whether a row was actually removed.",
    requiresFreshApproval: false,
  },
};
