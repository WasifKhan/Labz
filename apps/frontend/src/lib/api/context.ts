import type { StartupContextResponse } from "@waz/contracts";

import { request } from "./_client";

export const context = {
  startup: () => request<StartupContextResponse>("/api/context/startup"),
};
