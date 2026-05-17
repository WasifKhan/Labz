// Typed fetch helpers. The browser only ever talks to apps/backend/.
// Shapes come from @waz/contracts — never hand-rolled here.
//
// Per ADR-0036, this file composes per-domain modules into the
// public `api` object. The single fetch boundary lives in
// `_client.ts`; per-domain modules import `request` from there.

import { approvals } from "./approvals";
import { auth } from "./auth";
import { banking } from "./banking";
import { chat } from "./chat";
import { context } from "./context";
import { conversations } from "./conversations";
import { google } from "./google";
import { health, integrations, status, weather } from "./health-status";
import { healthMetrics } from "./health-metrics";
import { jobs } from "./jobs";
import { memory } from "./memory";
import { people } from "./people";
import { phone } from "./phone";
import { preferences } from "./preferences";
import { social } from "./social";
import { voice } from "./voice";

export { ApiError, errorMessage, onUnauthorized } from "./_client";
export type { Loadable } from "./_client";

export const api = {
  health,
  status,
  weather,
  integrations,
  auth,
  chat,
  voice,
  google,
  approvals,
  banking,
  jobs,
  people,
  preferences,
  phone,
  healthMetrics,
  context,
  memory,
  conversations,
  social,
};
