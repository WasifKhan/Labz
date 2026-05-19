/**
 * People-memory framework (ADR-0034).
 *
 * Read-only view over the static {@link PeopleMemoryService} registry
 * served by `GET /api/people`. The endpoint exposes the canonical
 * relational metadata Labeeb may want to inspect in the Focus Panel;
 * it intentionally does NOT expose the per-person `joking`,
 * `private`, or `serious` packets — those are chat-system-prompt
 * material only.
 */

export type PeopleGroup = "friends" | "family" | "other";

export interface PersonSummary {
  /** Stable kebab-case identifier. */
  id: string;
  /** Display name. */
  canonicalName: string;
  /** Lower-case aliases / nicknames the resolver matches. */
  aliases: string[];
  /** Which social circle the person sits in. */
  group: PeopleGroup;
  /** Short relational label ("best friend", "cousin", …). */
  relationshipCategory: string;
  /** One-line "our"-voice summary. */
  relationshipSummary: string;
  /** Trait keywords that allow indirect resolution. */
  traits: string[];
  /**
   * When true, Labz only volunteers this person's defining fact when
   * Labeeb asks directly (e.g. Rayan being the favourite cousin).
   */
  surfaceOnlyWhenAsked: boolean;
  /** Per-person safety notes layered on top of the persona guardrails. */
  safety: string[];
}

export interface PeopleListResponse {
  generatedAt: string;
  auditId: string;
  count: number;
  people: PersonSummary[];
}
