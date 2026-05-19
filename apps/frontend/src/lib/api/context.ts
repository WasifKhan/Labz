import type { StartupContextResponse } from "@labz/contracts";

import { request } from "./_client";

export const context = {
  startup: () => request<StartupContextResponse>("/api/context/startup"),
};
