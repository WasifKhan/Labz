import type { ChatRequest, ChatResponse } from "@waz/contracts";

import { request } from "./_client";

export const chat = (body: ChatRequest) =>
  request<ChatResponse>("/api/chat", {
    method: "POST",
    body: JSON.stringify(body),
  });
