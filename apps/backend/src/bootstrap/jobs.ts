import type { AppConfig } from "../config.js";
import type { DatabaseHandle } from "../db/index.js";
import type { OpenAiProvider } from "../providers/openai.js";
import type { ApprovalsService } from "../services/approvals.js";
import type { AuditLog } from "../services/audit.js";
import { CaptchaSolverService } from "../services/captcha/solver.js";
import type { GoogleService } from "../services/google/index.js";
import { JobsService } from "../services/jobs.js";

export interface BuiltJobs {
  captchaSolver: CaptchaSolverService;
  jobs: JobsService;
}

export function buildJobs(args: {
  config: AppConfig;
  audit: AuditLog;
  approvals: ApprovalsService;
  db: DatabaseHandle;
  google: GoogleService;
  llm: OpenAiProvider;
}): BuiltJobs {
  const { config, audit, approvals, db, google, llm } = args;
  const captchaSolver = new CaptchaSolverService(config, audit);
  const jobs = new JobsService(config, audit, approvals, db, {
    google,
    captchaSolver,
    llmProvider: llm,
  });
  return { captchaSolver, jobs };
}
