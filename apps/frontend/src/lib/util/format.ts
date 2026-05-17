// Shared formatting helpers. Add a helper here only when it has at
// least two real callers; specialized per-component versions (e.g.
// the "in 5m" relative format in jobs/ApplicationExecutionView) stay
// next to their consumer.

/**
 * Compact human-readable "X ago" / "just now" for an ISO timestamp.
 * Returns `"—"` when the input doesn't parse. Future timestamps drop
 * the " ago" suffix.
 */
export function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  const m = Math.round(Math.abs(diff) / 60_000);
  if (m < 1) return diff >= 0 ? "just now" : "now";
  if (m < 60) return `${m}m${diff >= 0 ? " ago" : ""}`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h${diff >= 0 ? " ago" : ""}`;
  const d = Math.round(h / 24);
  return `${d}d${diff >= 0 ? " ago" : ""}`;
}
