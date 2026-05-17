import type { VoiceCheckRequest, VoiceCheckResponse } from "@waz/contracts";

import { request } from "./_client";

export const voice = {
  verify: (body: VoiceCheckRequest) =>
    request<VoiceCheckResponse>("/api/voice/verify", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
