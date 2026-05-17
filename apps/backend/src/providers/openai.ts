import OpenAI from "openai";

import { ServiceUnavailableError, UpstreamError } from "../errors.js";

/**
 * OpenAI provider — server-side only.
 *
 * Authorized scopes: foundation-test chat at POST /api/chat (ADR-0003),
 * Gmail draft suggestions (ADR-0011), chat routing (ADR pending), memory
 * summarization/extraction paths already listed in backend CLAUDE.md, and
 * job relevance reranking (ADR-0037). No code path may instantiate this
 * provider outside server composition.
 *
 * The provider exposes a narrow LlmProvider interface so a future
 * routing ADR can swap or multiplex providers without touching the
 * chat service or the route.
 *
 * Hard rules:
 *   - The API key is read only inside this module and never logged.
 *   - The OpenAI client is created lazily so unit tests can run
 *     without a key.
 *   - Errors from OpenAI are translated to typed UpstreamError /
 *     ServiceUnavailableError; raw upstream messages are kept short
 *     and never include user prompts in the message.
 */

export interface LlmCompletionInput {
  systemPrompt: string;
  userPrompt: string;
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface LlmCompletionOutput {
  content: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface LlmProvider {
  /** Stable id used in logs / audit. */
  id: string;
  isConfigured(): boolean;
  complete(input: LlmCompletionInput): Promise<LlmCompletionOutput>;
}

export class OpenAiProvider implements LlmProvider {
  public readonly id = "openai";
  private client: OpenAI | null = null;

  constructor(private readonly apiKey: string | null) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async complete(input: LlmCompletionInput): Promise<LlmCompletionOutput> {
    if (!this.apiKey) {
      throw new ServiceUnavailableError(
        "OPENAI_API_KEY is not set; /api/chat is disabled.",
        { provider: "openai" },
      );
    }
    if (!this.client) {
      this.client = new OpenAI({ apiKey: this.apiKey, timeout: input.timeoutMs });
    }

    try {
      const res = await this.client.chat.completions.create({
        model: input.model,
        max_tokens: input.maxOutputTokens,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.userPrompt },
        ],
      });
      const content = res.choices[0]?.message?.content ?? "";
      const usage = res.usage
        ? {
            promptTokens: res.usage.prompt_tokens ?? 0,
            completionTokens: res.usage.completion_tokens ?? 0,
            totalTokens: res.usage.total_tokens ?? 0,
          }
        : undefined;
      return { content, model: res.model, usage };
    } catch (err: unknown) {
      // Keep the upstream message short and free of user payloads.
      // The full error is logged via Fastify's error handler with the
      // request id; that's the place to find detail, not the response.
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status: number }).status)
          : 0;
      const summary =
        err instanceof Error ? err.message.slice(0, 200) : "unknown upstream error";
      if (status === 401 || status === 403) {
        throw new UpstreamError("OpenAI rejected the credentials.", {
          provider: "openai",
          upstreamStatus: status,
        });
      }
      if (status === 429) {
        throw new UpstreamError("OpenAI rate-limited the request.", {
          provider: "openai",
          upstreamStatus: status,
        });
      }
      throw new UpstreamError("OpenAI request failed.", {
        provider: "openai",
        upstreamStatus: status || null,
        summary,
      });
    }
  }
}
