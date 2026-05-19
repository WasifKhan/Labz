import type { FastifyInstance } from "fastify";
import type {
  DocsDocumentModifyExecuteResponse,
  DocsDocumentModifyPrepareResponse,
  DocsDocumentModifyRequest,
  GoogleMutationExecuteRequest,
} from "@labz/contracts";

import { jsonObject, requireString, stringField } from "../_body.js";

export async function registerDocsRoutes(app: FastifyInstance): Promise<void> {
  // ===================================================================
  // Docs mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: DocsDocumentModifyRequest;
    Reply: DocsDocumentModifyPrepareResponse;
  }>("/api/google/docs/document/modify/prepare", async (req) => {
    const body = jsonObject<DocsDocumentModifyRequest>(req.body);
    return app.services.google.mutations.prepareDocsDocumentModify({
      documentId: stringField(body, "documentId"),
      requests: Array.isArray(body.requests) ? body.requests : [],
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: DocsDocumentModifyExecuteResponse;
  }>("/api/google/docs/document/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeDocsDocumentModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });
}
