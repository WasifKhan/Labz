/**
 * In-memory sliding-window rate limiter (ADR-0022).
 *
 * Labz has exactly one user, so we don't need Redis. A per-IP map of
 * timestamps, swept on read, is enough — and it keeps the
 * dependency surface minimal. Buckets share a process; if/when the
 * backend horizontally scales beyond one instance, swap this out for
 * Upstash / Redis behind the same interface.
 *
 * Limits are conservative-but-not-annoying for a single user:
 *   - /api/auth/login: 20 / 5 min per IP
 *   - /api/auth/google/callback: 20 / 5 min per IP
 *   - default sensitive bucket: 120 / 1 min per IP
 *
 * Limit is enforced per (bucketName, clientKey). `clientKey` is
 * normally the remote IP; for tests we accept a fixed string.
 */

export interface RateLimitConfig {
  /** Max requests within `windowMs`. */
  max: number;
  /** Sliding window in milliseconds. */
  windowMs: number;
}

export interface RateLimitDecision {
  ok: boolean;
  /** Remaining allowance in this window. */
  remaining: number;
  /** Ms until the window has fully drained. */
  resetMs: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(private readonly nowMs: () => number = Date.now) {}

  check(bucket: string, client: string, cfg: RateLimitConfig): RateLimitDecision {
    const now = this.nowMs();
    const key = `${bucket}::${client}`;
    const cutoff = now - cfg.windowMs;
    const arr = this.buckets.get(key) ?? [];
    // Drop expired timestamps.
    let i = 0;
    while (i < arr.length && arr[i]! < cutoff) i++;
    const live = i === 0 ? arr : arr.slice(i);
    if (live.length >= cfg.max) {
      const oldest = live[0] ?? now;
      this.buckets.set(key, live);
      return {
        ok: false,
        remaining: 0,
        resetMs: Math.max(0, oldest + cfg.windowMs - now),
      };
    }
    live.push(now);
    this.buckets.set(key, live);
    return {
      ok: true,
      remaining: Math.max(0, cfg.max - live.length),
      resetMs: cfg.windowMs,
    };
  }

  /** Test seam: clear all buckets. */
  reset(): void {
    this.buckets.clear();
  }
}

/** Conservative defaults. */
export const DEFAULT_LIMITS = {
  authLogin: { max: 20, windowMs: 5 * 60 * 1000 },
  authCallback: { max: 20, windowMs: 5 * 60 * 1000 },
  sensitive: { max: 120, windowMs: 60 * 1000 },
} as const satisfies Record<string, RateLimitConfig>;
