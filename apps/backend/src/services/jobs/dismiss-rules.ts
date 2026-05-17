import { randomUUID } from "node:crypto";

import type { CanonicalJob, StandingDismissRule } from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";
import { ValidationError } from "../../errors.js";

import { normalizeCompany } from "./canonical-identity.js";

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

export const SUPPORTED_DISMISS_RULE_KINDS: ReadonlySet<DismissRuleKind> =
  new Set(["company"]);

interface RuleRow {
  id: string;
  kind: string;
  match_value: string;
  display_value: string;
  reason: string | null;
  created_at: string;
}

/**
 * Pre-validated rule input. The service layer is responsible for
 * normalizing the raw operator-supplied value into this shape via
 * `prepareDismissRuleInput`. The repository accepts the validated
 * shape and does not re-validate.
 */
export interface CreateRuleInput {
  kind: DismissRuleKind;
  /** Normalized match value (e.g. "acme"). */
  matchValue: string;
  /** Operator-supplied display value (preserved for the history view). */
  displayValue: string;
  /** Optional free-form reason; already bounded to 280 chars. */
  reason: string | null;
}

export class DismissRulesRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreateRuleInput): { rule: StandingDismissRule; created: boolean } {
    const existing = this.findByMatch(input.kind, input.matchValue);
    if (existing) return { rule: existing, created: false };

    const id = `dr-${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare<[string, string, string, string, string | null, string]>(
        `INSERT INTO dismiss_rules (
          id, kind, match_value, display_value, reason, created_at
        ) VALUES (?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.kind,
        input.matchValue,
        input.displayValue,
        input.reason,
        now,
      );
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

/**
 * True iff the canonical job matches any active rule. Pure rule-
 * evaluation engine — no DB, no service state. The service layer
 * (`JobsService.listAvailableJobs`, `applyCanonical`) calls this
 * with the active-rules snapshot returned from
 * `DismissRulesRepository.listAll()`.
 */
export function matchesDismissRule(
  rules: readonly StandingDismissRule[],
  job: CanonicalJob,
): StandingDismissRule | null {
  if (rules.length === 0) return null;
  const company = normalizeCompany(job.company);
  for (const rule of rules) {
    if (rule.kind === "company" && rule.matchValue === company) {
      return rule;
    }
  }
  return null;
}

/**
 * Service-layer validator. Throws `ValidationError` when the raw
 * operator-supplied input cannot be turned into a valid
 * `CreateRuleInput`. The repository accepts only the validated
 * shape; this keeps every input-shape concern in one place at the
 * service boundary.
 */
export function prepareDismissRuleInput(input: {
  kind: DismissRuleKind | string;
  value: string;
  reason?: string | null;
}): CreateRuleInput {
  if (!SUPPORTED_DISMISS_RULE_KINDS.has(input.kind as DismissRuleKind)) {
    throw new ValidationError(
      `Unsupported dismiss-rule kind "${input.kind}". Supported: company.`,
    );
  }
  const display = (input.value ?? "").trim();
  if (display.length === 0) {
    throw new ValidationError("Rule value is required.");
  }
  const kind = input.kind as DismissRuleKind;
  const normalized = normalizeRuleValue(kind, display);
  if (normalized.length === 0) {
    throw new ValidationError(
      `Rule value "${display}" normalizes to an empty string; refusing.`,
    );
  }
  return {
    kind,
    matchValue: normalized,
    displayValue: display,
    reason: normaliseReason(input.reason),
  };
}

function normaliseReason(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, 280);
}
