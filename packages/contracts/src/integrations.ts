// ---------- Integrations ----------------------------------------------

export type IntegrationStatus =
  | "not-configured"
  | "configured-not-authorized"
  | "authorized";

export interface IntegrationDescriptor {
  id: string;
  displayName: string;
  status: IntegrationStatus;
  /** ADR id that would authorize this integration (or null if none yet). */
  authorizingAdr: string | null;
  /** Free-text notes for the operator. Never includes secrets. */
  notes: string;
}

export interface IntegrationsResponse {
  integrations: IntegrationDescriptor[];
  timestamp: string;
}

