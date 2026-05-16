// ---------- Audit (scaffolding) ---------------------------------------

import type { Reversibility, RiskClass } from "./approvals.js";

export type AuditOutcome =
  | "success"
  | "failure"
  | "denied"
  | "partial"
  | "timed-out";

export interface AuditEntry {
  id: string;
  timestamp: string;
  /** Acting agent / surface (e.g. "backend.routes.chat"). */
  actor: string;
  /** Action class executed. */
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  target: string;
  outcome: AuditOutcome;
  /** Approval id if this action required an approval. */
  approvalId?: string;
  /** Structured, redacted detail. Never raw credentials or full sensitive payloads. */
  detail: Record<string, unknown>;
}

export interface AuditListResponse {
  entries: AuditEntry[];
  /** Total entries currently held in the buffer (may be more than returned). */
  total: number;
  /** Foundation slice: in-memory only. See ADR-0002 / ADR-0003. */
  durable: boolean;
  timestamp: string;
}

