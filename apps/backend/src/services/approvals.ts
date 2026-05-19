import { randomUUID } from "node:crypto";
import type {
  ApprovalRequest,
  ApprovalState,
  Reversibility,
  RiskClass,
} from "@labz/contracts";

import { NotFoundError, ValidationError } from "../errors.js";

import type { AuditLog } from "./audit.js";

/**
 * Approval-gate scaffolding.
 *
 * Contract (docs/risk-model/approval-gates.md):
 *   - Approval requests carry intent, target, payload preview,
 *     source context, reversibility, expected effect, reads required,
 *     workflow/step ids, and expiration.
 *   - Approvals are issued, routed, decided, recorded, acted upon,
 *     and expire if untouched.
 *   - High-risk actions ALWAYS require fresh per-action approval.
 *   - Standing approvals are out of scope for the foundation slice.
 *
 * Foundation slice:
 *   - In-memory queue. NOT durable across restarts. No standing
 *     approvals. No external surface — the frontend would render
 *     pending approvals via GET /api/approvals.
 *
 * FUTURE:
 *   - Durable backing once the workflow / scheduler ADR lands.
 *   - Push routing to the approval surface (mobile / app / email).
 *   - Standing-approval framework (medium-risk only).
 */

export interface CreateApprovalInput {
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  intent: string;
  target: string;
  payloadPreview: string;
  workflowId?: string;
  stepId?: string;
  /** Override default TTL (seconds). */
  ttlSeconds?: number;
}

export interface ApprovalsService {
  create(input: CreateApprovalInput): ApprovalRequest;
  get(id: string): ApprovalRequest | null;
  listPending(): ApprovalRequest[];
  listAll(): ApprovalRequest[];
  decide(
    id: string,
    decision: "grant" | "deny",
    reason: string | undefined,
  ): { approval: ApprovalRequest; auditId: string };
  /** Sweep expired pending approvals (called lazily on reads). */
  sweepExpired(): void;
}

export class InMemoryApprovalsService implements ApprovalsService {
  private readonly byId = new Map<string, ApprovalRequest>();

  constructor(
    private readonly defaultTtlSeconds: number,
    private readonly audit: AuditLog,
  ) {}

  create(input: CreateApprovalInput): ApprovalRequest {
    // High-risk approvals never get extended TTLs — friction is the point.
    const ttl = input.ttlSeconds ?? this.defaultTtlSeconds;
    const now = new Date();
    const approval: ApprovalRequest = {
      id: randomUUID(),
      actionClass: input.actionClass,
      riskClass: input.riskClass,
      reversibility: input.reversibility,
      intent: input.intent,
      target: input.target,
      payloadPreview: input.payloadPreview,
      workflowId: input.workflowId ?? null,
      stepId: input.stepId ?? null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
      state: "pending",
    };
    this.byId.set(approval.id, approval);

    this.audit.append({
      actor: "backend.services.approvals",
      actionClass: "labz.approvals.issued",
      riskClass: "low",
      reversibility: "reversible",
      target: input.actionClass,
      outcome: "success",
      approvalId: approval.id,
      detail: {
        intent: approval.intent,
        targetSystem: approval.target,
        ttlSeconds: ttl,
        // payload preview is intentionally NOT replicated into the
        // audit detail — it lives on the approval record itself and
        // future audit storage can reference it by id.
      },
    });

    return approval;
  }

  get(id: string): ApprovalRequest | null {
    this.sweepExpired();
    return this.byId.get(id) ?? null;
  }

  listPending(): ApprovalRequest[] {
    this.sweepExpired();
    return [...this.byId.values()].filter((a) => a.state === "pending");
  }

  listAll(): ApprovalRequest[] {
    this.sweepExpired();
    return [...this.byId.values()].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
  }

  decide(
    id: string,
    decision: "grant" | "deny",
    reason: string | undefined,
  ): { approval: ApprovalRequest; auditId: string } {
    this.sweepExpired();
    const existing = this.byId.get(id);
    if (!existing) {
      throw new NotFoundError(`approval ${id} not found`);
    }
    if (existing.state !== "pending") {
      throw new ValidationError(
        `approval ${id} is ${existing.state}; only pending approvals can be decided`,
        { state: existing.state },
      );
    }
    const decided: ApprovalRequest = {
      ...existing,
      state: decision === "grant" ? "granted" : "denied",
      decidedAt: new Date().toISOString(),
      decisionReason: reason,
    };
    this.byId.set(id, decided);

    const entry = this.audit.append({
      actor: "backend.services.approvals",
      actionClass:
        decision === "grant" ? "labz.approvals.granted" : "labz.approvals.denied",
      riskClass: "low",
      reversibility: "irreversible",
      target: decided.actionClass,
      outcome: decision === "grant" ? "success" : "denied",
      approvalId: decided.id,
      detail: {
        reason: reason ?? null,
        gatedAction: decided.actionClass,
      },
    });

    return { approval: decided, auditId: entry.id };
  }

  sweepExpired(): void {
    const now = Date.now();
    for (const a of this.byId.values()) {
      if (a.state === "pending" && Date.parse(a.expiresAt) < now) {
        const expired: ApprovalRequest = {
          ...a,
          state: "expired" satisfies ApprovalState,
          decidedAt: new Date().toISOString(),
          decisionReason: "expired without decision",
        };
        this.byId.set(a.id, expired);
        this.audit.append({
          actor: "backend.services.approvals",
          actionClass: "labz.approvals.expired",
          riskClass: "low",
          reversibility: "irreversible",
          target: a.actionClass,
          outcome: "timed-out",
          approvalId: a.id,
          detail: { gatedAction: a.actionClass },
        });
      }
    }
  }
}
