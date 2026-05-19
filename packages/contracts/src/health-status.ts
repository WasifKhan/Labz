// ---------- Health / status -------------------------------------------

import type { LayerStatus } from "./common.js";

export interface HealthResponse {
  status: "ok";
  service: "labz-backend";
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface StatusResponse {
  service: "labz-backend";
  environment: "development" | "production" | "test";
  layers: {
    auth: LayerStatus;
    integrations: LayerStatus;
    orchestration: LayerStatus;
    persistence: LayerStatus;
    llm: LayerStatus;
    audit: LayerStatus;
    approvals: LayerStatus;
    /** Identity + per-source readiness for Labeeb-first personal context (ADR-0007). */
    personal: PersonalContextStatus;
  };
  authorizedIntegrations: string[];
  /**
   * True iff every integration the home page treats as REQUIRED is
   * healthy. When false, the frontend renders a load-time error
   * state naming `missingRequired` instead of degrading panels
   * silently (ADR-0007 §4 / root CLAUDE.md §5.5).
   */
  requiredIntegrationsReady: boolean;
  /** Stable keys identifying broken required integrations. */
  missingRequired: string[];
  timestamp: string;
}

/**
 * Status of Labeeb-first personal context. Reports identity load state
 * and per-source readiness so the frontend can show a single, clear
 * error when something required is broken.
 */
export interface PersonalContextStatus extends LayerStatus {
  /** True iff display name + primary email are loaded from config. */
  identityLoaded: boolean;
  /** Configured display name, when loaded. Non-secret. */
  displayName: string | null;
  /** Configured primary email, when loaded. Non-secret. */
  primaryEmail: string | null;
  /** Per-source readiness used by the home page panels. */
  sources: PersonalContextSource[];
}

export type PersonalContextSourceState =
  /** OAuth client / env not configured. */
  | "not-configured"
  /** Configured but not connected. */
  | "not-connected"
  /** Connected but missing the scope this surface needs. */
  | "scope-missing"
  /** Ready to serve reads. */
  | "ready"
  /** Configured surface required by the UI but reachable in error. */
  | "error";

export interface PersonalContextSource {
  /** Stable id used by the frontend, e.g. "google.gmail". */
  id: string;
  /** Human-readable label, e.g. "Gmail". */
  label: string;
  state: PersonalContextSourceState;
  /** Whether the home page treats this source as required at load. */
  required: boolean;
  /** Short, safe-for-display reason for the current state. */
  reason: string;
}

