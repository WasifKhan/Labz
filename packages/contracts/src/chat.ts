// ---------- Chat (foundation-test, ADR-0003) --------------------------

import type { FocusCard } from "./chat-focus.js";

export interface ChatRequest {
  prompt: string;
  /** Optional override; defaults to the backend's configured model. */
  model?: string;
  /**
   * Optional client-stable session id (ADR-0021). When present the
   * backend threads this message into the existing conversation
   * record. When absent a fresh session is created and its id is
   * echoed back in the response so the frontend can latch it in
   * localStorage.
   */
  sessionId?: string;
  /** Optional source-surface label (defaults to "chat"). */
  surface?: string;
}

export interface ChatResponse {
  /** Audit-log entry id for the call. */
  auditId: string;
  model: string;
  content: string;
  /** Token usage if the provider returned it. */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latencyMs: number;
  timestamp: string;
  /**
   * Persistent-conversation echo (ADR-0021). The session id is
   * either the one the client sent or a freshly-minted one; per-
   * message ids let the client cross-reference back to the
   * durable log later.
   */
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
  /**
   * Number of durable-memory records the chat service retrieved
   * and injected into the system prompt. Surfaced for the
   * inspection UI; never includes the record contents.
   */
  memoryUsed: number;
  /**
   * Optional Focus Panel side-effect (two-pass chat router). When
   * present, the frontend dispatches a matching FocusSelection so
   * the central widget renders the gathered context (email compose
   * preview, upcoming calendar events, memory search hits). The
   * natural-language `content` field still carries the chat reply.
   */
  focus?: FocusCard;
}

