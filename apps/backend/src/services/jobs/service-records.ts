import type {
  ApplicationPackage,
  ApplicationRecordsResponse,
} from "@waz/contracts";

import { NotFoundError } from "../../errors.js";

import { allowJobsAction, type JobsContext } from "./_service-deps.js";

export function listPackages(ctx: JobsContext): ApplicationPackage[] {
  return [...ctx.packages.values()].sort((a, b) =>
    b.preparedAt.localeCompare(a.preparedAt),
  );
}

export function getPackage(
  ctx: JobsContext,
  id: string,
): ApplicationPackage | null {
  return ctx.packages.get(id) ?? null;
}

export function listApplicationRecords(
  ctx: JobsContext,
): ApplicationRecordsResponse {
  allowJobsAction("jobs.application.records.read");
  return {
    records: ctx.attempts.listAll(),
    timestamp: new Date().toISOString(),
  };
}

export function updatePackage(
  ctx: JobsContext,
  id: string,
  patch: Partial<
    Pick<
      ApplicationPackage,
      "state" | "approvalId" | "updatedAt" | "lastTransitionAuditId"
    >
  >,
): ApplicationPackage {
  const existing = ctx.packages.get(id);
  if (!existing) throw new NotFoundError(`Application "${id}" not found.`);
  const next: ApplicationPackage = { ...existing, ...patch } as ApplicationPackage;
  ctx.packages.set(id, next);
  return next;
}
