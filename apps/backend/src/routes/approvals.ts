import type { FastifyInstance } from "fastify";
import type {
  ApprovalDecisionRequest,
  ApprovalDecisionResponse,
  ApprovalsListResponse,
} from "@waz/contracts";

import { NotFoundError, ValidationError } from "../errors.js";

export async function registerApprovalsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: ApprovalsListResponse }>("/api/approvals", async () => {
    return {
      approvals: app.services.approvals.listAll(),
      timestamp: new Date().toISOString(),
    };
  });

  app.get<{ Reply: ApprovalsListResponse }>("/api/approvals/pending", async () => {
    return {
      approvals: app.services.approvals.listPending(),
      timestamp: new Date().toISOString(),
    };
  });

  app.post<{
    Params: { id: string };
    Body: ApprovalDecisionRequest;
    Reply: ApprovalDecisionResponse;
  }>("/api/approvals/:id/decision", async (req) => {
    const id = req.params.id;
    const body = req.body as Partial<ApprovalDecisionRequest> | null;
    if (!body || typeof body !== "object") {
      throw new ValidationError("request body must be a JSON object");
    }
    if (body.decision !== "grant" && body.decision !== "deny") {
      throw new ValidationError('decision must be "grant" or "deny"');
    }
    const existing = app.services.approvals.get(id);
    if (!existing) {
      throw new NotFoundError(`approval ${id} not found`);
    }
    if (existing.state !== "pending") {
      throw new ValidationError(
        `approval ${id} is ${existing.state}; only pending approvals can be decided`,
        { state: existing.state },
      );
    }
    return app.services.approvals.decide(id, body.decision, body.reason);
  });
}
