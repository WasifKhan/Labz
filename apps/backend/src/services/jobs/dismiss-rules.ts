import { randomUUID } from "node:crypto";

import type { CanonicalJob, StandingDismissRule } from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";
import { ValidationError } from "../../errors.js";

import { normalizeCompany } from "./canonical.js";

/**
 * Standing dismiss rules (ADR-0014).
 *
 * A standing rule says "I am never interested in jobs from <company>"
 * (or, in future, a different kind of match). It is a durable,
 * audit-logged, low-risk local marker — like a saved filter, not a
 * provider-side preference.
 *
 * Invariants:
 *
 *   1. `UNIQUE(kind, match_value)` — re-creating the same rule
 *      returns the existing row instead of erroring.
 *
 *   2. `match_value` is always the normalized form (so "Acme, Inc."
 *      and "Acme" collapse to one rule). `display_value` preserves the
 *      operator-supplied casing for the history view; the read-time
 *      filter only uses `match_value`.
 *
 *   3. Read-time filter, not write-time tagging. Active rules are
 *      consulted by `JobsService.listAvailableJobs` and applied as a
 *      set difference against the canonical-jobs list. Removing a
 *      rule lets matching jobs reappear on the next available call —
 *      no synthetic dismissal rows to clean up.
 *
 *   4. The rule never overrides an explicit operator click. An apply
 *      against a rule-blocked canonical job still succeeds (the user
 *      typed a URL or used a command); the service emits a
 *      `standing_rule_overridden` warning so the audit + UI can see
 *      the override happened.
 */

export type DismissRuleKind = "company";

const SUPPORTED_KINDS: ReadonlySet<DismissRuleKind> = new Set(["company"]);

interface RuleRow {
  id: string;
  kind: string;
  match_value: string;
  display_value: string;
  reason: string | null;
  created_at: string;
}

export interface CreateRuleInput {
  kind: DismissRuleKind;
  /** Raw operator-supplied value (e.g. "Acme, Inc."). Normalized server-side. */
  value: string;
  /** Optional free-form reason; bounded to 280 chars. */
  reason?: string | null;
}

export class DismissRulesRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreateRuleInput): { rule: StandingDismissRule; created: boolean } {
    if (!SUPPORTED_KINDS.has(input.kind)) {
      throw new ValidationError(
        `Unsupported dismiss-rule kind "${input.kind}". Supported: company.`,
      );
    }
    const display = input.value.trim();
    if (display.length === 0) {
      throw new ValidationError("Rule value is required.");
    }
    const normalized = normalizeRuleValue(input.kind, display);
    if (normalized.length === 0) {
      throw new ValidationError(
        `Rule value "${display}" normalizes to an empty string; refusing.`,
      );
    }
    const reason = normaliseReason(input.reason);

    const existing = this.findByMatch(input.kind, normalized);
    if (existing) return { rule: existing, created: false };

    const id = `dr-${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare<[string, string, string, string, string | null, string]>(
        `INSERT INTO dismiss_rules (
          id, kind, match_value, display_value, reason, created_at
        ) VALUES (?,?,?,?,?,?)`,
      )
      .run(id, input.kind, normalized, display, reason, now);
    return { rule: this.findById(id)!, created: true };
  }

  delete(id: string): boolean {
    const res = this.db
      .prepare<[string]>("DELETE FROM dismiss_rules WHERE id = ?")
      .run(id);
    return res.changes > 0;
  }

  findById(id: string): StandingDismissRule | null {
    const row = this.db
      .prepare<[string], RuleRow>("SELECT * FROM dismiss_rules WHERE id = ?")
      .get(id);
    return row ? this.materialise(row) : null;
  }

  findByMatch(
    kind: DismissRuleKind,
    matchValue: string,
  ): StandingDismissRule | null {
    const row = this.db
      .prepare<[string, string], RuleRow>(
        "SELECT * FROM dismiss_rules WHERE kind = ? AND match_value = ?",
      )
      .get(kind, matchValue);
    return row ? this.materialise(row) : null;
  }

  listAll(): StandingDismissRule[] {
    const rows = this.db
      .prepare<[], RuleRow>(
        "SELECT * FROM dismiss_rules ORDER BY created_at DESC",
      )
      .all();
    return rows.map((r) => this.materialise(r));
  }

  /**
   * True iff the canonical job matches any active rule. The caller
   * (JobsService) consults this on `listAvailableJobs` and on
   * `applyCanonical` (to emit an override warning).
   */
  matches(rules: StandingDismissRule[], job: CanonicalJob): StandingDismissRule | null {
    if (rules.length === 0) return null;
    const company = normalizeCompany(job.company);
    for (const rule of rules) {
      if (rule.kind === "company" && rule.matchValue === company) {
        return rule;
      }
    }
    return null;
  }

  private materialise(row: RuleRow): StandingDismissRule {
    return {
      id: row.id,
      kind: row.kind as DismissRuleKind,
      matchValue: row.match_value,
      displayValue: row.display_value,
      reason: row.reason,
      createdAt: row.created_at,
    };
  }
}

export function normalizeRuleValue(
  kind: DismissRuleKind,
  raw: string,
): string {
  if (kind === "company") return normalizeCompany(raw);
  return raw.trim().toLowerCase();
}

function normaliseReason(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, 280);
}
