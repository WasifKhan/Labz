// ---------- Approvals (scaffolding) -----------------------------------

export type RiskClass = "low" | "medium" | "high";
export type Reversibility = "reversible" | "partially-reversible" | "irreversible";
export type ApprovalState = "pending" | "granted" | "denied" | "expired";

export interface ApprovalRequest {
  /** Stable id assigned by the backend. */
  id: string;
  /** Action class (e.g. "google.calendar.event.update"). */
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  /** One-sentence human-readable intent (per docs/risk-model/approval-gates.md §1). */
  intent: string;
  /** Target system/resource — never a secret. */
  target: string;
  /** Substantive payload preview shown to Labeeb. */
  payloadPreview: string;
  /** Workflow / step ids for trace correlation. */
  workflowId: string | null;
  stepId: string | null;
  /** ISO timestamps. */
  createdAt: string;
  expiresAt: string;
  state: ApprovalState;
  /** Populated when state ≠ "pending". */
  decidedAt?: string;
  decisionReason?: string;
}

export interface ApprovalsListResponse {
  approvals: ApprovalRequest[];
  timestamp: string;
}

export interface ApprovalDecisionRequest {
  decision: "grant" | "deny";
  /** Optional reason captured in the audit log. */
  reason?: string;
}

export interface ApprovalDecisionResponse {
  approval: ApprovalRequest;
  auditId: string;
}

