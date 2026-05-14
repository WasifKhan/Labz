import type { FastifyInstance } from "fastify";
import type { LayerStatus, StatusResponse } from "@waz/contracts";

export async function registerStatusRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: StatusResponse }>("/api/status", async () => {
    const config = app.appConfig;
    const integrationsLayer = app.services.integrations.describe();
    const orchestrationLayer = app.services.orchestration.describe();
    const personal = await app.services.personalContext.describe();

    const auth: LayerStatus = {
      name: "auth",
      status: "stub",
      notes:
        "Backend-side session/authz adapter. Delegates to the runtime's " +
        "Identity / Permissioning agent (not implemented). The static " +
        "permission catalog in services/permissions.ts gates every action.",
    };
    const persistence: LayerStatus = {
      name: "persistence",
      status: config.database.url ? "configured" : "not-configured",
      notes: config.database.url
        ? "DATABASE_URL present. No schema is committed yet (see ADR-0002)."
        : "DATABASE_URL not set. Foundation slice runs without persistence.",
    };
    const llm: LayerStatus = {
      name: "llm",
      status: config.llm.openaiConfigured ? "configured" : "not-configured",
      notes: config.llm.openaiConfigured
        ? `OpenAI configured. Authorized for /api/chat only (ADR-0003). Model: ${config.llm.openaiModel}.`
        : "OPENAI_API_KEY not set. /api/chat returns 503.",
    };
    const audit: LayerStatus = {
      name: "audit",
      status: app.services.audit.isDurable() ? "ready" : "stub",
      notes: app.services.audit.isDurable()
        ? "Durable audit log."
        : "In-memory audit ring buffer. NOT durable across restarts. " +
          "Foundation-slice only — see docs/security/audit-logging.md.",
    };
    const approvalsLayer: LayerStatus = {
      name: "approvals",
      status: "stub",
      notes:
        "In-memory approvals queue with TTL. No push surface yet. " +
        "Standing approvals are not implemented in the foundation slice.",
    };

    // Required-integration health: per ADR-0007, the home page treats
    // identity + chat model + Google read surfaces as required. The
    // frontend uses `missingRequired` to render a single, named error
    // state at load time instead of letting panels degrade silently.
    const missingRequired = personal.sources
      .filter((s) => s.required && s.state !== "ready")
      .map((s) => s.id);

    return {
      service: "waz-backend",
      environment: config.nodeEnv,
      layers: {
        auth,
        integrations: integrationsLayer,
        orchestration: orchestrationLayer,
        persistence,
        llm,
        audit,
        approvals: approvalsLayer,
        personal,
      },
      authorizedIntegrations: app.services.integrations.authorizedIds(),
      requiredIntegrationsReady: missingRequired.length === 0,
      missingRequired,
      timestamp: new Date().toISOString(),
    };
  });
}
