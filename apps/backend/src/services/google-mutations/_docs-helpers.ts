export function summarizeDocsRequests(requests: Array<Record<string, unknown>>): string {
  // Coarse structural summary — ADR-0009 §5 forbids logging the
  // full diff text. We tag each request by its top-level key.
  const counts = new Map<string, number>();
  for (const r of requests) {
    const key = Object.keys(r)[0] ?? "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
}
