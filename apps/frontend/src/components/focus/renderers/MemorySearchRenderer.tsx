import type { MemoryHit, MemoryScope } from "@labz/contracts";

/**
 * Focus renderer for chat-router memory search results.
 *
 * Labeeb-first transparency (CLAUDE.md §16): this is Labeeb's own memory
 * — no sensitivity hedging, no "you might not want to see this"
 * warnings. Records are shown verbatim with provenance and salience.
 */
export interface MemorySearchRendererProps {
  query: string;
  scope: MemoryScope;
  hits: MemoryHit[];
}

export function MemorySearchRenderer({
  query,
  scope,
  hits,
}: MemorySearchRendererProps) {
  return (
    <div className="focus-pane focus-pane--memory-search">
      <header className="focus-pane-header">
        <h2>Memory · {scopeLabel(scope)}</h2>
        <p className="muted">
          {hits.length === 0
            ? `No matches for "${query}".`
            : `${hits.length} match${hits.length === 1 ? "" : "es"} for "${query}".`}
        </p>
      </header>
      {hits.length > 0 && (
        <ul className="focus-list memory-search-list">
          {hits.map((h) => (
            <li key={h.id} className="memory-search-row">
              <div className="memory-search-meta">
                <span className="memory-search-kind">{h.kind}</span>
                <span className="memory-search-source muted">
                  {h.sourceLabel || h.source}
                </span>
                <span className="memory-search-salience muted">
                  salience {h.salience}
                </span>
              </div>
              <p className="memory-search-content">{h.content}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function scopeLabel(scope: MemoryScope): string {
  switch (scope) {
    case "diary":
      return "Diary";
    case "long_term":
      return "Long term";
    case "belief_system":
      return "Belief system";
    case "any":
    default:
      return "All sources";
  }
}
