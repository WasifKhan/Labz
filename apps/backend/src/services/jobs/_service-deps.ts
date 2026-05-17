import type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationRecord,
  CanonicalJob,
  JobDetail,
  JobProviderId,
} from "@waz/contracts";

import type { AppConfig } from "../../config.js";
import type { DatabaseHandle } from "../../db/index.js";
import type { JobProvider } from "../../providers/jobs/index.js";
import type { LlmProvider } from "../../providers/openai.js";
import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import type { GoogleService } from "../google/index.js";
import { assertAllow } from "../permissions.js";

import type { ApplicationAttemptRepository } from "./application-attempts.js";
import type { ValidationProbe } from "./application-runner.js";
import type { BrowserApplyPort } from "./browser-apply-port.js";
import type { CanonicalJobRepository } from "./canonical.js";
import type { DismissRulesRepository } from "./dismiss-rules.js";
import type { DismissedJobsRepository } from "./dismissed.js";
import type { JobDiscoveryService } from "./discovery.js";
import type { JobUrlValidator } from "./url-validator.js";

/**
 * Context interface — the `this`-shape JobsService presents to its
 * extracted free-function method bodies. Every field is the same
 * reference held on the JobsService instance.
 */
export interface JobsContext {
  readonly config: AppConfig;
  readonly audit: AuditLog;
  readonly approvals: ApprovalsService;
  readonly db: DatabaseHandle;
  readonly providers: Map<JobProviderId, JobProvider>;
  readonly packages: Map<string, ApplicationPackage>;
  readonly google: GoogleService | null;
  readonly canonical: CanonicalJobRepository;
  readonly attempts: ApplicationAttemptRepository;
  readonly dismissed: DismissedJobsRepository;
  readonly rules: DismissRulesRepository;
  readonly discovery: JobDiscoveryService;
  readonly urlValidator: JobUrlValidator;
  readonly llm: LlmProvider | null;
  readonly browserApply: BrowserApplyPort | null;

  // Cross-method delegations the free functions need to call on the
  // shell (so they reach overridable instance behaviour, not a
  // re-imported free function).
  prepareApplication: (
    input: import("@waz/contracts").ApplicationPreparationRequest,
  ) => Promise<import("@waz/contracts").ApplicationPackageResponse>;
  submitApplication: (
    appId: string,
    approvalId?: string | undefined,
  ) => Promise<import("@waz/contracts").ApplicationSubmissionResponse>;
  jobDetail: (
    jobId: string,
  ) => Promise<import("@waz/contracts").JobDetailResponse>;
  updatePackage: (
    id: string,
    patch: Partial<
      Pick<
        ApplicationPackage,
        "state" | "approvalId" | "updatedAt" | "lastTransitionAuditId"
      >
    >,
  ) => ApplicationPackage;
}

export function allowJobsAction(actionClass: string): void {
  // 'require-approval' is tolerated here — the submission flow
  // handles approvals explicitly. Listing/status/detail/prepare are
  // low-risk and return 'allow'.
  assertAllow(actionClass, {
    onNonAllow: "forbidden-on-deny",
    messageStyle: "plain",
  });
}

export const MAX_LIVE_POSTING_AGE_DAYS = 30;

export const TARGET_AVAILABLE_JOBS = 10;
export const AVAILABLE_DISCOVERY_OVERFETCH_FACTOR = 20;
export const MAX_AVAILABLE_DISCOVERY_PER_PROVIDER = 500;

export function isUnavailableByFreshness(job: CanonicalJob): boolean {
  if (!job.postedAt) return true;
  const posted = Date.parse(job.postedAt);
  if (!Number.isFinite(posted)) return true;
  const ageMs = Date.now() - posted;
  if (ageMs <= 0) return false;
  return ageMs > MAX_LIVE_POSTING_AGE_DAYS * 24 * 60 * 60 * 1000;
}

export function rejectionLogJob(job: CanonicalJob): {
  id: string;
  title: string;
  company: string;
  location: string;
  source: JobProviderId;
  postedAt: string | null;
} {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    source: job.primaryProvider,
    postedAt: job.postedAt,
  };
}

// Re-exported so downstream submodules don't need to reach back into
// the package barrel for these shapes.
export type {
  ApplicationDocumentRef,
  ApplicationPackage,
  ApplicationRecord,
  CanonicalJob,
  JobDetail,
  ValidationProbe,
};
