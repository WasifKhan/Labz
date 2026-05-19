import type { FastifyInstance } from "fastify";
import type { HealthResponse } from "@labz/contracts";

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async (): Promise<HealthResponse> => {
    return {
      status: "ok",
      service: "labz-backend",
      version: process.env.LABZ_VERSION ?? "0.0.0-dev",
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  });

  app.get("/ready", async (_req, reply) => {
    // Readiness gates would check downstream dependencies (DB, runtime).
    // For the foundation slice there is nothing wired up yet, so we report
    // ready iff the process is up. This deliberately fails closed once
    // dependencies are added — see infrastructure/CLAUDE.md.
    reply.code(200).send({ status: "ready" });
  });
}
