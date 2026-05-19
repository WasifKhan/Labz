import type { FastifyInstance } from "fastify";
import type {
  HealthActivityResponse,
  HealthHeartRateResponse,
  HealthProviderStatus,
  HealthSleepResponse,
  HealthSummaryResponse,
  HealthWorkoutsResponse,
} from "@labz/contracts";

/**
 * Health / smartwatch integration routes. All read-only — health
 * data is sensitive memory and there is no write path here.
 *
 * Mounted under `/api/health/*` to avoid collision with the
 * `/health` liveness probe in routes/health.ts.
 */
export async function registerHealthMetricsRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get<{ Reply: HealthProviderStatus }>(
    "/api/health/provider-status",
    async () => app.services.health.status(),
  );

  app.get<{ Reply: HealthSummaryResponse }>(
    "/api/health/summary",
    async () => app.services.health.summary(),
  );

  app.get<{ Reply: HealthSleepResponse }>(
    "/api/health/sleep",
    async () => app.services.health.sleep(),
  );

  app.get<{ Reply: HealthHeartRateResponse }>(
    "/api/health/heart-rate",
    async () => app.services.health.heartRate(),
  );

  app.get<{ Reply: HealthActivityResponse }>(
    "/api/health/activity",
    async () => app.services.health.activity(),
  );

  app.get<{
    Reply: HealthWorkoutsResponse;
    Querystring: { limit?: string };
  }>("/api/health/workouts", async (req) => {
    const limit = Number(req.query.limit ?? "10");
    const safe = Number.isFinite(limit) ? Math.trunc(limit) : 10;
    return app.services.health.workouts(safe);
  });
}
