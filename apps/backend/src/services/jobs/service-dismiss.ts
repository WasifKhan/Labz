import type {
  CreateStandingDismissRuleRequest,
  CreateStandingDismissRuleResponse,
  DeleteStandingDismissRuleResponse,
  DismissedJobsResponse,
  JobDismissRequest,
  JobDismissResponse,
  JobRestoreResponse,
  StandingDismissRulesResponse,
} from "@waz/contracts";

import { NotFoundError, ValidationError } from "../../errors.js";

import {
  matchesDismissRule,
  prepareDismissRuleInput,
} from "./dismiss-rules.js";
import { allowJobsAction, type JobsContext } from "./_service-deps.js";

export function dismissCanonical(
  ctx: JobsContext,
  canonicalJobId: string,
  request: JobDismissRequest = {},
): JobDismissResponse {
  allowJobsAction("jobs.application.dismiss");
  const canonical = ctx.canonical.read(canonicalJobId);
  if (!canonical) {
    throw new NotFoundError(`Canonical job "${canonicalJobId}" not found.`);
  }
  const existingRecord = ctx.attempts.findByCanonical(canonicalJobId);
  if (existingRecord && existingRecord.status === "applied") {
    throw new ValidationError(
      `Canonical job "${canonicalJobId}" was already applied to and ` +
        `cannot be dismissed. Applied jobs stay in the history view.`,
    );
  }
  const dismissal = ctx.dismissed.dismiss(canonical, {
    reason: request.reason ?? null,
  });
  const auditEntry = ctx.audit.append({
    actor: "backend.services.jobs.applications",
    actionClass: "jobs.application.dismiss",
    riskClass: "low",
    reversibility: "reversible",
    target: `jobs:canonical:${canonicalJobId}`,
    outcome: "success",
    detail: {
      canonicalJobId,
      canonicalHash: canonical.canonicalHash,
      hasReason: dismissal.reason !== null,
      reasonLength: dismissal.reason?.length ?? 0,
    },
  });
  return {
    dismissal,
    auditId: auditEntry.id,
    timestamp: new Date().toISOString(),
  };
}

export function restoreCanonical(
  ctx: JobsContext,
  canonicalJobId: string,
): JobRestoreResponse {
  allowJobsAction("jobs.application.restore");
  const dismissal = ctx.dismissed.findByCanonical(canonicalJobId);
  if (!dismissal) {
    throw new NotFoundError(
      `Canonical job "${canonicalJobId}" is not currently dismissed.`,
    );
  }
  const canonicalStillPresent = ctx.canonical.read(canonicalJobId) !== null;
  const applied = ctx.attempts.liveCanonicalJobIds().has(canonicalJobId);
  ctx.dismissed.restore(canonicalJobId);
  const auditEntry = ctx.audit.append({
    actor: "backend.services.jobs.applications",
    actionClass: "jobs.application.restore",
    riskClass: "low",
    reversibility: "reversible",
    target: `jobs:canonical:${canonicalJobId}`,
    outcome: "success",
    detail: {
      canonicalJobId,
      canonicalHash: dismissal.canonicalHash,
      canonicalStillPresent,
      suppressedByApplication: applied,
    },
  });
  return {
    canonicalJobId,
    // Both gates must hold: the canonical row must still exist AND no
    // application record may still exclude it. Otherwise the restore
    // succeeds but the job will not reappear in the active feed.
    reappearsInFeed: canonicalStillPresent && !applied,
    auditId: auditEntry.id,
    timestamp: new Date().toISOString(),
  };
}

export function listDismissedJobs(ctx: JobsContext): DismissedJobsResponse {
  allowJobsAction("jobs.application.dismissed.read");
  return {
    dismissals: ctx.dismissed.listAll(),
    timestamp: new Date().toISOString(),
  };
}

export function createStandingDismissRule(
  ctx: JobsContext,
  request: CreateStandingDismissRuleRequest,
): CreateStandingDismissRuleResponse {
  allowJobsAction("jobs.standing_rule.create");
  if (!request || typeof request !== "object") {
    throw new ValidationError("request body must be a JSON object");
  }
  if (request.kind !== "company") {
    throw new ValidationError(
      `Unsupported standing-rule kind "${request.kind}". Supported: company.`,
    );
  }
  if (typeof request.value !== "string" || request.value.trim().length === 0) {
    throw new ValidationError("value is required");
  }
  const { rule, created } = ctx.rules.create(
    prepareDismissRuleInput({
      kind: request.kind,
      value: request.value,
      reason: request.reason ?? null,
    }),
  );
  // Count current canonical rows the rule will suppress. We re-use
  // `matches` rather than running a SQL join so the normalization
  // logic stays in one place.
  let matchedActiveJobs = 0;
  const active = ctx.canonical.listAvailable(new Set());
  for (const j of active) {
    if (matchesDismissRule([rule], j) !== null) matchedActiveJobs += 1;
  }
  const auditEntry = ctx.audit.append({
    actor: "backend.services.jobs.applications",
    actionClass: "jobs.standing_rule.create",
    riskClass: "low",
    reversibility: "reversible",
    target: `jobs:standing_rule:${rule.id}`,
    outcome: "success",
    detail: {
      ruleId: rule.id,
      kind: rule.kind,
      matchValue: rule.matchValue,
      created,
      matchedActiveJobs,
      hasReason: rule.reason !== null,
    },
  });
  return {
    rule,
    created,
    auditId: auditEntry.id,
    matchedActiveJobs,
    timestamp: new Date().toISOString(),
  };
}

export function deleteStandingDismissRule(
  ctx: JobsContext,
  ruleId: string,
): DeleteStandingDismissRuleResponse {
  allowJobsAction("jobs.standing_rule.delete");
  const existing = ctx.rules.findById(ruleId);
  if (!existing) {
    throw new NotFoundError(`Standing dismiss rule "${ruleId}" not found.`);
  }
  const removed = ctx.rules.delete(ruleId);
  if (!removed) {
    throw new NotFoundError(`Standing dismiss rule "${ruleId}" not found.`);
  }
  const auditEntry = ctx.audit.append({
    actor: "backend.services.jobs.applications",
    actionClass: "jobs.standing_rule.delete",
    riskClass: "low",
    reversibility: "reversible",
    target: `jobs:standing_rule:${ruleId}`,
    outcome: "success",
    detail: {
      ruleId,
      kind: existing.kind,
      matchValue: existing.matchValue,
    },
  });
  return {
    ruleId,
    auditId: auditEntry.id,
    timestamp: new Date().toISOString(),
  };
}

export function listStandingDismissRules(
  ctx: JobsContext,
): StandingDismissRulesResponse {
  allowJobsAction("jobs.standing_rule.read");
  return {
    rules: ctx.rules.listAll(),
    timestamp: new Date().toISOString(),
  };
}
