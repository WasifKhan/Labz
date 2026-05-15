import type { FastifyInstance } from "fastify";
import type {
  ApplicationPackageResponse,
  ApplicationPreparationRequest,
  ApplicationRecordsResponse,
  ApplicationSubmissionRequest,
  ApplicationSubmissionResponse,
  ApplicationsListResponse,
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

import { ValidationError } from "../errors.js";

export async function registerJobsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: JobProviderStatusResponse }>(
    "/api/jobs/status",
    async () => app.services.jobs.status(),
  );

  app.get<{
    Querystring: { perProvider?: string };
    Reply: JobListingsResponse;
  }>("/api/jobs/listings", async (req) => {
    const raw = req.query.perProvider;
    const per = raw === undefined ? 1 : Number(raw);
    if (raw !== undefined && !Number.isFinite(per)) {
      throw new ValidationError("perProvider must be a number");
    }
    return app.services.jobs.sampleListings(per);
  });

  app.get<{ Params: { id: string }; Reply: JobDetailResponse }>(
    "/api/jobs/:id",
    async (req) => app.services.jobs.jobDetail(decodeURIComponent(req.params.id)),
  );

  app.get<{ Params: { id: string }; Reply: CandidatePackageResponse }>(
    "/api/jobs/:id/candidate-package",
    async (req) =>
      app.services.jobs.buildCandidatePackage(decodeURIComponent(req.params.id)),
  );

  app.get<{ Reply: ApplicationsListResponse }>(
    "/api/jobs/applications",
    async () => ({
      packages: app.services.jobs.listPackages(),
      timestamp: new Date().toISOString(),
    }),
  );

  app.post<{
    Body: ApplicationPreparationRequest;
    Reply: ApplicationPackageResponse;
  }>("/api/jobs/applications/prepare", async (req) => {
    return app.services.jobs.prepareApplication(req.body);
  });

  app.post<{
    Params: { id: string };
    Body: ApplicationSubmissionRequest;
    Reply: ApplicationSubmissionResponse;
  }>("/api/jobs/applications/:id/submit", async (req) => {
    const body = req.body as Partial<ApplicationSubmissionRequest> | null;
    if (!body || typeof body !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    if (body.acknowledgeStub !== true) {
      throw new ValidationError(
        "acknowledgeStub must be true. This endpoint is a stub and " +
          "never performs a real third-party submission.",
      );
    }
    return app.services.jobs.submitApplication(req.params.id, body.approvalId);
  });

  // ---- Canonical (deduplicated) feed --------------------------------

  app.get<{
    Querystring: { perProvider?: string };
    Reply: AvailableJobsResponse;
  }>("/api/jobs/available", async (req) => {
    const raw = req.query.perProvider;
    const per = raw === undefined ? 5 : Number(raw);
    if (raw !== undefined && !Number.isFinite(per)) {
      throw new ValidationError("perProvider must be a number");
    }
    return app.services.jobs.listAvailableJobs(per);
  });

  app.post<{
    Params: { id: string };
    Body: ApplyCanonicalRequest | null;
    Reply: ApplyCanonicalResponse;
  }>("/api/jobs/canonical/:id/apply", async (req) => {
    const body = (req.body ?? {}) as ApplyCanonicalRequest;
    return app.services.jobs.applyCanonical(
      decodeURIComponent(req.params.id),
      body,
    );
  });

  app.get<{ Reply: ApplicationRecordsResponse }>(
    "/api/jobs/application-records",
    async () => app.services.jobs.listApplicationRecords(),
  );

  // ---- Dismissals (ADR-0013, "not interested") ----------------------

  app.post<{
    Params: { id: string };
    Body: JobDismissRequest | null;
    Reply: JobDismissResponse;
  }>("/api/jobs/canonical/:id/dismiss", async (req) => {
    const body = (req.body ?? {}) as JobDismissRequest;
    return app.services.jobs.dismissCanonical(
      decodeURIComponent(req.params.id),
      body,
    );
  });

  app.post<{
    Params: { id: string };
    Reply: JobRestoreResponse;
  }>("/api/jobs/canonical/:id/restore", async (req) =>
    app.services.jobs.restoreCanonical(decodeURIComponent(req.params.id)),
  );

  app.get<{ Reply: DismissedJobsResponse }>(
    "/api/jobs/dismissed",
    async () => app.services.jobs.listDismissedJobs(),
  );

  // ---- Standing dismiss rules (ADR-0014) ----------------------------

  app.get<{ Reply: StandingDismissRulesResponse }>(
    "/api/jobs/standing-rules",
    async () => app.services.jobs.listStandingDismissRules(),
  );

  app.post<{
    Body: CreateStandingDismissRuleRequest | null;
    Reply: CreateStandingDismissRuleResponse;
  }>("/api/jobs/standing-rules", async (req) => {
    const body = req.body as Partial<CreateStandingDismissRuleRequest> | null;
    if (!body || typeof body !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    return app.services.jobs.createStandingDismissRule(
      body as CreateStandingDismissRuleRequest,
    );
  });

  app.delete<{
    Params: { id: string };
    Reply: DeleteStandingDismissRuleResponse;
  }>("/api/jobs/standing-rules/:id", async (req) =>
    app.services.jobs.deleteStandingDismissRule(
      decodeURIComponent(req.params.id),
    ),
  );
}
