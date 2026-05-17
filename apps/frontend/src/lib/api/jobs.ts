import type {
  ApplicationPackageResponse,
  ApplicationPreparationRequest,
  ApplicationRecordsResponse,
  ApplicationSubmissionRequest,
  ApplicationSubmissionResponse,
  ApplyCanonicalRequest,
  ApplyCanonicalResponse,
  AvailableJobsResponse,
  CandidatePackageResponse,
  CreateStandingDismissRuleRequest,
  CreateStandingDismissRuleResponse,
  DeleteStandingDismissRuleResponse,
  DismissedJobsResponse,
  JobDetailResponse,
  JobDismissRequest,
  JobDismissResponse,
  JobListingsResponse,
  JobProviderStatusResponse,
  JobRestoreResponse,
  StandingDismissRulesResponse,
} from "@waz/contracts";

import { request } from "./_client";

export const jobs = {
  status: () => request<JobProviderStatusResponse>("/api/jobs/status"),
  listings: (perProvider?: number) =>
    request<JobListingsResponse>(
      `/api/jobs/listings${perProvider ? `?perProvider=${perProvider}` : ""}`,
    ),
  detail: (jobId: string) =>
    request<JobDetailResponse>(`/api/jobs/${encodeURIComponent(jobId)}`),
  candidatePackage: (jobId: string) =>
    request<CandidatePackageResponse>(
      `/api/jobs/${encodeURIComponent(jobId)}/candidate-package`,
    ),
  prepareApplication: (body: ApplicationPreparationRequest) =>
    request<ApplicationPackageResponse>("/api/jobs/applications/prepare", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  submitApplication: (id: string, body: ApplicationSubmissionRequest) =>
    request<ApplicationSubmissionResponse>(
      `/api/jobs/applications/${encodeURIComponent(id)}/submit`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  available: (perProvider?: number) =>
    request<AvailableJobsResponse>(
      `/api/jobs/available${perProvider ? `?perProvider=${perProvider}` : ""}`,
    ),
  applyCanonical: (canonicalId: string, body: ApplyCanonicalRequest = {}) =>
    request<ApplyCanonicalResponse>(
      `/api/jobs/canonical/${encodeURIComponent(canonicalId)}/apply`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  applicationRecords: () =>
    request<ApplicationRecordsResponse>("/api/jobs/application-records"),
  dismiss: (canonicalId: string, body: JobDismissRequest = {}) =>
    request<JobDismissResponse>(
      `/api/jobs/canonical/${encodeURIComponent(canonicalId)}/dismiss`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  restore: (canonicalId: string) =>
    request<JobRestoreResponse>(
      `/api/jobs/canonical/${encodeURIComponent(canonicalId)}/restore`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  dismissed: () => request<DismissedJobsResponse>("/api/jobs/dismissed"),
  standingRules: () =>
    request<StandingDismissRulesResponse>("/api/jobs/standing-rules"),
  createStandingRule: (body: CreateStandingDismissRuleRequest) =>
    request<CreateStandingDismissRuleResponse>("/api/jobs/standing-rules", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteStandingRule: (ruleId: string) =>
    request<DeleteStandingDismissRuleResponse>(
      `/api/jobs/standing-rules/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" },
    ),
};
