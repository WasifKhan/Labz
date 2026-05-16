/**
 * JobUrlValidator — best-effort reachability check for external job
 * posting URLs.
 *
 * Background: the user-facing job detail view renders an "Open
 * original posting" link, and a 404 link is worse than no link.
 * Fixture URLs are knowably bad and the frontend already suppresses
 * them via `source.fixture`. Live URLs, however, can rot — a posting
 * filled or pulled hours after Wasif sees it will still render as a
 * clickable link. The validator catches that case cheaply and is
 * unrelated to the apply flow's own wire / browser execution.
 *
 * This validator probes each live URL with a HEAD request (falling
 * back to a tiny GET on `405 Method Not Allowed`), caches the verdict
 * for `JOB_URL_VALIDATION_TTL_MS` (default 24h), and dedups concurrent
 * checks against the same URL. The result is consumed by the
 * `CanonicalJobRepository`: `JobSourceRef.urlValid` is set to `null`
 * (unchecked), `true` (reachable), or `false` (broken / 4xx / 5xx /
 * network error), and the frontend's `pickExternalPostingUrl` skips
 * sources whose status is `false`.
 *
 * Storage: in-memory cache **mirrored to SQLite** via an injectable
 * `UrlVerdictStore`. The store hydrates the in-memory map on boot
 * and persists every probe verdict. Result: cold restarts keep the
 * verdicts they already earned, and a freshly-deployed instance
 * doesn't briefly advertise URLs that previous runs already proved
 * broken. The TTL still applies — rows older than `ttlMs` are
 * treated as unknown both in-memory and on hydrate.
 *
 * Audit: discovery already audits the refresh as a whole. A URL
 * probe is a read-only HTTP call with no provider auth; we do NOT
 * mint a separate audit entry per probe — the probe count would
 * dwarf the rest of the audit log without adding meaningful signal.
 */

/** Verdict the validator stores for a URL. */
export type JobUrlVerdict = "ok" | "broken" | "unknown";

export interface JobUrlValidatorOptions {
  /** TTL after which a cached verdict is considered stale. */
  ttlMs?: number;
  /** Per-probe timeout. */
  timeoutMs?: number;
  /** Override for tests. */
  fetchImpl?: typeof fetch;
  /** Override clock for deterministic TTL tests. */
  now?: () => number;
  /**
   * Durable backing store. When provided, the validator hydrates its
   * in-memory cache from the store on construction and persists every
   * fresh verdict back to it. Omit for ephemeral / unit-test usage.
   */
  store?: UrlVerdictStore;
}

/**
 * Durable backing for the in-memory cache. Implementations write the
 * verdict + timestamp keyed by URL. The validator never reads from
 * the store at request time — it only hydrates once at construction
 * and writes through on probe completion. That keeps the hot path
 * synchronous.
 */
export interface UrlVerdictStore {
  /** Load every row. Stale rows are filtered by the validator. */
  loadAll(): Array<{ url: string; verdict: "ok" | "broken"; at: number }>;
  /** Persist (or update) a single URL verdict. Never throws on caller. */
  upsert(url: string, verdict: "ok" | "broken", at: number): void;
}

interface CacheEntry {
  verdict: "ok" | "broken";
  at: number;
}

/** Default 24-hour cache lifetime. Live URLs are revalidated each day. */
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
/** 5-second per-probe timeout — long enough for a real ATS, short
 *  enough that a hung connection can't block discovery. */
const DEFAULT_TIMEOUT_MS = 5_000;

export class JobUrlValidator {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<"ok" | "broken">>();
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly store: UrlVerdictStore | undefined;

  constructor(opts: JobUrlValidatorOptions = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.store = opts.store;
    // Hydrate the in-memory cache from durable storage, skipping rows
    // that already exceed the TTL — those will be re-probed naturally
    // on the next read.
    if (this.store) {
      const cutoff = this.now() - this.ttlMs;
      for (const row of this.store.loadAll()) {
        if (row.at < cutoff) continue;
        this.cache.set(row.url, { verdict: row.verdict, at: row.at });
      }
    }
  }

  /**
   * Synchronous read for the canonical-job materializer. Returns the
   * current verdict without launching a probe. Callers wanting a fresh
   * answer should `void validate(url)` to prime the cache.
   */
  peek(url: string): JobUrlVerdict {
    const entry = this.cache.get(url);
    if (!entry) return "unknown";
    if (this.now() - entry.at > this.ttlMs) return "unknown";
    return entry.verdict;
  }

  /**
   * Validate a URL and cache the verdict. Concurrent calls for the
   * same URL share a single in-flight Promise. Failures (network
   * errors, timeouts, non-2xx/3xx) are recorded as `"broken"` and
   * still cached so the next page render doesn't hammer the server.
   */
  async validate(url: string): Promise<"ok" | "broken"> {
    const cached = this.cache.get(url);
    if (cached && this.now() - cached.at <= this.ttlMs) {
      return cached.verdict;
    }
    const existing = this.inflight.get(url);
    if (existing) return existing;

    const promise = this.probe(url).finally(() => this.inflight.delete(url));
    this.inflight.set(url, promise);
    return promise;
  }

  /**
   * Fire-and-forget priming used by the discovery pipeline. Errors
   * are swallowed — the worst case is we re-probe on next read.
   */
  prime(url: string): void {
    void this.validate(url).catch(() => undefined);
  }

  private async probe(url: string): Promise<"ok" | "broken"> {
    let verdict: "ok" | "broken";
    try {
      const head = await this.requestWithTimeout(url, "HEAD");
      if (head.status === 405 || head.status === 501) {
        // Some ATSes (notably older Lever endpoints) refuse HEAD.
        // Retry with GET; we don't read the body.
        const get = await this.requestWithTimeout(url, "GET");
        verdict = isReachable(get.status) ? "ok" : "broken";
      } else {
        verdict = isReachable(head.status) ? "ok" : "broken";
      }
    } catch {
      verdict = "broken";
    }
    const at = this.now();
    this.cache.set(url, { verdict, at });
    if (this.store) {
      try {
        this.store.upsert(url, verdict, at);
      } catch {
        // Persistence failures are non-fatal — the in-memory verdict
        // still applies for the rest of this process's lifetime.
      }
    }
    return verdict;
  }

  private async requestWithTimeout(
    url: string,
    method: "HEAD" | "GET",
  ): Promise<Response> {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        method,
        redirect: "follow",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(t);
    }
  }
}

function isReachable(status: number): boolean {
  return status >= 200 && status < 400;
}
