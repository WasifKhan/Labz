import type { ChatRequest, ChatResponse } from "@labz/contracts";

import { request } from "./_client";

export const chat = (body: ChatRequest) =>
  request<ChatResponse>("/api/chat", {
    method: "POST",
    body: JSON.stringify(body),
  });
