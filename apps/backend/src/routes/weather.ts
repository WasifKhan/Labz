import type { FastifyInstance } from "fastify";
import type { WeatherCurrentResponse } from "@labz/contracts";

export async function registerWeatherRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/weather/current", async (req): Promise<WeatherCurrentResponse> => {
    const query = req.query as { location?: string };
    return app.services.weather.current(query.location ?? "toronto");
  });
}
