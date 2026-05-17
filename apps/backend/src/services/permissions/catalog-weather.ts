import type { ActionDescriptor } from "./_types.js";

export const WEATHER_CATALOG: Record<string, ActionDescriptor> = {
  "weather.current.read": {
    actionClass: "weather.current.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read current public weather and short hourly forecast for a configured location.",
    requiresFreshApproval: false,
  },
};
