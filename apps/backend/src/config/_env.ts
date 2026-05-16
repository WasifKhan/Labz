// Shared env-read helpers used by every per-section config loader.
//
// Each function fails CLOSED — a missing required env var throws a
// loud Error rather than falling back to undefined. Optional reads
// return `null` so consumers can distinguish "absent" from "empty
// string", and the `redactConfig` mirror can record presence without
// echoing the value.

export function readString(name: string, fallback?: string): string {
  const value = process.env[name];
  if (value !== undefined && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable: ${name}`);
}

export function readNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  }
  return parsed;
}

export function readOptional(name: string): string | null {
  const v = process.env[name];
  return v === undefined || v === "" ? null : v;
}

export function clampInt(value: number, min: number, max: number): number {
  const trunc = Math.trunc(value);
  if (Number.isNaN(trunc)) return min;
  return Math.min(Math.max(trunc, min), max);
}

/**
 * Merge an optional primary slug + an optional comma-separated list
 * of secondary slugs into one de-duplicated array. Preserves input
 * order so the primary appears first when present. Empty / blank
 * entries are dropped.
 */
export function mergeSlugs(
  primary: string | null,
  csv: string | null,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const v = raw.trim();
    if (v.length === 0 || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  if (primary) push(primary);
  if (csv) for (const raw of csv.split(",")) push(raw);
  return out;
}
