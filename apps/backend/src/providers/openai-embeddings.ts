import OpenAI from "openai";

import { ServiceUnavailableError, UpstreamError } from "../errors.js";

/**
 * OpenAI embeddings provider — server-side only.
 *
 * Authorised scope (ADR-0023): semantic memory retrieval inside
 * `MemoryStoreService`. Fourth authorised OpenAI consumer after
 * chat (LlmProvider), TTS (OpenAiSpeechProvider), and Gmail draft
 * suggest (LlmProvider, ADR-0011). No other code path may
 * instantiate this provider; routes never embed user input
 * directly — every call flows through `MemoryStoreService`.
 *
 * Hard rules:
 *   - The API key is read only inside this module and never logged.
 *   - The OpenAI client is created lazily so unit tests can run
 *     without a key.
 *   - Errors are translated to typed UpstreamError /
 *     ServiceUnavailableError; raw upstream messages are kept short
 *     and never include the input text in the message.
 *   - Vectors are returned plain (number[][]); the caller is
 *     responsible for storage shape, dim validation, and audit.
 */

export interface EmbeddingBatchInput {
  texts: string[];
  model: string;
  timeoutMs: number;
}

export interface EmbeddingBatchOutput {
  vectors: number[][];
  model: string;
  dim: number;
}

export interface EmbeddingProvider {
  /** Stable id used in logs / audit. */
  id: string;
  isConfigured(): boolean;
  embed(input: EmbeddingBatchInput): Promise<EmbeddingBatchOutput>;
}

export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  public readonly id = "openai-embeddings";
  private client: OpenAI | null = null;

  constructor(private readonly apiKey: string | null) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async embed(input: EmbeddingBatchInput): Promise<EmbeddingBatchOutput> {
    if (!this.apiKey) {
      throw new ServiceUnavailableError(
        "OPENAI_API_KEY is not set; embeddings are disabled.",
        { provider: this.id },
      );
    }
    if (input.texts.length === 0) {
      return { vectors: [], model: input.model, dim: 0 };
    }
    if (!this.client) {
      this.client = new OpenAI({ apiKey: this.apiKey, timeout: input.timeoutMs });
    }
    try {
      const res = await this.client.embeddings.create({
        model: input.model,
        input: input.texts,
      });
      const vectors = res.data.map((d) => d.embedding as number[]);
      const dim = vectors[0]?.length ?? 0;
      return { vectors, model: res.model, dim };
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status: number }).status)
          : 0;
      const summary =
        err instanceof Error ? err.message.slice(0, 200) : "unknown upstream error";
      if (status === 401 || status === 403) {
        throw new UpstreamError("OpenAI rejected the credentials.", {
          provider: this.id,
          upstreamStatus: status,
        });
      }
      if (status === 429) {
        throw new UpstreamError("OpenAI rate-limited the request.", {
          provider: this.id,
          upstreamStatus: status,
        });
      }
      throw new UpstreamError("OpenAI embeddings request failed.", {
        provider: this.id,
        upstreamStatus: status || null,
        summary,
      });
    }
  }
}
