// Shared MIME / byte-size helpers. Component-local `shortMime`
// variants stay where they are — each call site tunes the label set
// to the data it actually displays (Drive uses DIR/IMG, Gmail uses
// PDF/XLS/DOC, etc.), so consolidating those would be a behavior
// change.

/**
 * Compact human-readable byte size. `null` formats as `"—"` so
 * surfaces without a known size can use the same renderer.
 */
export function formatBytes(n: number | null): string {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
