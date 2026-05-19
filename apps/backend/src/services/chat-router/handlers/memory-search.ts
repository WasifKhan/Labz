import type { FocusCard, MemoryHit, MemoryRecord, MemoryScope } from "@labz/contracts";

import type { MemoryStoreService } from "../../memory/store.js";

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "of", "in", "on", "to", "for", "with",
  "is", "are", "was", "were", "be", "been", "being", "have", "has", "had",
  "do", "does", "did", "what", "when", "where", "who", "why", "how",
  "my", "me", "i", "we", "us", "our", "ours", "myself", "yourself",
  "show", "tell", "find", "search", "about", "from", "say", "said",
]);

const MAX_HITS = 12;

export interface ResolveMemoryInput {
  query: string;
  scope: MemoryScope;
}

export interface ResolveMemoryOutput {
  ok: boolean;
  reason: string;
  focus: FocusCard | null;
}

/**
 * Memory-search handler. Calls the existing semantic retrieval path
 * (lexical + cosine when embeddings are configured), then post-filters
 * by scope (diary / long_term / belief_system / any). Returns up to
 * MAX_HITS records projected to MemoryHit for the Focus Panel.
 */
export async function resolveMemorySearch(
  store: MemoryStoreService,
  input: ResolveMemoryInput,
): Promise<ResolveMemoryOutput> {
  const query = input.query.trim();
  if (!query) {
    return { ok: false, reason: "empty-query", focus: null };
  }
  const keywords = extractKeywords(query);
  let records: MemoryRecord[];
  try {
    records = await store.retrieveWithSemantics({
      keywords,
      queryText: query,
      limit: MAX_HITS * 3, // fetch more so post-scope filter still has volume
      includeRecent: false,
    });
  } catch (err) {
    return {
      ok: false,
      reason: `memory-fetch-failed:${err instanceof Error ? err.name : "unknown"}`,
      focus: null,
    };
  }
  const filtered = records.filter((r) => matchesScope(r, input.scope)).slice(0, MAX_HITS);
  const hits: MemoryHit[] = filtered.map((r) => ({
    id: r.id,
    kind: r.kind,
    content: r.content,
    source: r.source,
    sourceLabel: r.sourceLabel,
    salience: r.salience,
  }));
  const focus: FocusCard = {
    kind: "memory-search",
    query,
    scope: input.scope,
    hits,
  };
  return { ok: true, reason: "ok", focus };
}

function matchesScope(record: MemoryRecord, scope: MemoryScope): boolean {
  switch (scope) {
    case "any":
      return true;
    case "diary":
      return record.source === "diary";
    case "long_term":
      return (
        record.source === "drive" &&
        /\blong[\s-]?term\b/i.test(record.sourceLabel)
      );
    case "belief_system":
      return (
        record.source === "drive" &&
        /\bbelief[\s-]?system\b/i.test(record.sourceLabel)
      );
    default:
      return true;
  }
}

function extractKeywords(query: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const tokens = query.match(/[A-Za-z0-9_']+/g) ?? [];
  for (const t of tokens) {
    const raw = t.toLowerCase().replace(/^'+|'+$/g, "");
    if (raw.length < 2) continue;
    if (STOPWORDS.has(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= 12) break;
  }
  return out;
}
