// Shared HTTP helper for job-board providers.
//
// Previously duplicated byte-for-byte in ashby.ts, lever.ts, and
// greenhouse.ts. Promoted here so a future change (header tweak,
// timeout tuning, retry policy) lands in one place instead of three.
//
// Discipline (mirrors `JobProvider` contract in `types.ts`):
//   - Single request, no retries.
//   - Short timeout supplied via `ProviderConfig.timeoutMs`.
//   - Polite User-Agent so the upstream careers-page proxies can
//     identify Waz.
//   - The `cfg.fetchImpl` seam is preserved so tests can inject a
//     stub fetch.

import type { ProviderConfig } from "./types.js";

export async function fetchJson(
  url: string,
  cfg: ProviderConfig,
): Promise<unknown> {
  const f = cfg.fetchImpl ?? fetch;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), cfg.timeoutMs);
  try {
    const res = await f(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "waz-jobs/0.0" },
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}
