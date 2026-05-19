import type { FocusCard, MemoryScope } from "@labz/contracts";

/** Names of tools the classifier may emit. */
export type ChatToolIntent =
  | "gmail.compose"
  | "calendar.upcoming"
  | "memory.search"
  | "none";

/** Raw structured result the classifier LLM returns. */
export type ClassifierResult =
  | {
      intent: "gmail.compose";
      params: {
        /** "self" or a literal email address. */
        to: string;
        subject?: string;
        body: string;
      };
    }
  | {
      intent: "calendar.upcoming";
      params: { limit?: number };
    }
  | {
      intent: "memory.search";
      params: { query: string; scope?: MemoryScope };
    }
  | { intent: "none" };

/**
 * Result the router hands back to ChatService. The chat service uses
 * `focus` to populate the response and `assistantHint` to enrich
 * pass-2's system prompt so the LLM acknowledges what was shown.
 */
export interface RouterOutput {
  intent: ChatToolIntent;
  focus: FocusCard | null;
  /**
   * Short hint appended to the pass-2 system prompt. Tells the LLM
   * what just appeared in the Focus Panel so its reply matches the
   * widget rather than producing redundant content.
   */
  assistantHint: string;
  /** Audit metadata; never contains user prompt text. */
  diagnostic: {
    classifier: {
      ok: boolean;
      reason: string;
      latencyMs: number;
      model: string;
    };
    handler: {
      ok: boolean;
      reason: string;
      latencyMs: number;
    } | null;
  };
}
