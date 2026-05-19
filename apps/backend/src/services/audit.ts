import { randomUUID } from "node:crypto";
import type {
  AuditEntry,
  AuditOutcome,
  Reversibility,
  RiskClass,
} from "@labz/contracts";

/**
 * Audit log scaffolding.
 *
 * Contract (docs/security/audit-logging.md):
 *   - Append-only, queryable, durable record of every external action,
 *     approval decision, sensitive memory write, and authorization
 *     decision.
 *
 * Foundation slice:
 *   - In-memory ring buffer. NOT DURABLE. Process restart loses
 *     history. This is acceptable only because no integration is
 *     authorized and no high-risk action runs yet.
 *
 * FUTURE: durable backing.
 *   - When the audit-tier ADR lands (deferred-item #11 in ADR-0001),
 *     replace the ring buffer with the chosen storage tier. The
 *     `AuditLog` interface below is the swap point — callers depend
 *     on the interface, not the implementation.
 *
 * FUTURE: tamper-evidence.
 *   - The ADR must also pick a tamper-evidence mechanism (hash chain,
 *     signed entries, external notarization). Until then, treat the
 *     log as advisory, not forensically sound.
 */

export interface AuditAppendInput {
  actor: string;
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  target: string;
  outcome: AuditOutcome;
  approvalId?: string;
  /** Structured, redacted detail. Caller is responsible for redaction. */
  detail?: Record<string, unknown>;
}

export interface AuditQuery {
  /** Return at most N most-recent entries (default 100, max 500). */
  limit?: number;
  /** Filter by actor prefix. */
  actorPrefix?: string;
  /** Filter by action class prefix. */
  actionPrefix?: string;
}

export interface AuditLog {
  append(input: AuditAppendInput): AuditEntry;
  list(query: AuditQuery): { entries: AuditEntry[]; total: number };
  /** Always false for the in-memory implementation. */
  isDurable(): boolean;
}

export class InMemoryAuditLog implements AuditLog {
  private readonly buffer: AuditEntry[] = [];

  constructor(private readonly capacity: number) {
    if (capacity <= 0) throw new Error("audit buffer capacity must be > 0");
  }

  append(input: AuditAppendInput): AuditEntry {
    const entry: AuditEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      actor: input.actor,
      actionClass: input.actionClass,
      riskClass: input.riskClass,
      reversibility: input.reversibility,
      target: input.target,
      outcome: input.outcome,
      approvalId: input.approvalId,
      detail: input.detail ?? {},
    };
    this.buffer.push(entry);
    while (this.buffer.length > this.capacity) this.buffer.shift();
    return entry;
  }

  list(query: AuditQuery): { entries: AuditEntry[]; total: number } {
    const limit = Math.min(Math.max(query.limit ?? 100, 1), 500);
    let view = this.buffer;
    if (query.actorPrefix) {
      view = view.filter((e) => e.actor.startsWith(query.actorPrefix!));
    }
    if (query.actionPrefix) {
      view = view.filter((e) => e.actionClass.startsWith(query.actionPrefix!));
    }
    const entries = view.slice(-limit).reverse();
    return { entries, total: view.length };
  }

  isDurable(): boolean {
    return false;
  }
}
