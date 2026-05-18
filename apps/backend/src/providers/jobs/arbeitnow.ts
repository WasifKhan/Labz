import type { JobListing, JobProviderState } from "@waz/contracts";

import { fetchJson } from "./_fetch.js";
import type {
  JobProvider,
  ProviderConfig,
  ProviderDetailResult,
  ProviderListResult,
  ProviderSubmitInput,
  ProviderSubmitOutcome,
} from "./types.js";

const ARBEITNOW_ENDPOINT = "https://www.arbeitnow.com/api/job-board-api";
const ARBEITNOW_MAX_AGE_DAYS = 30;
const ARBEITNOW_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CacheEntry {
  fetchedAt: number;
  listings: JobListing[];
}

/**
 * Broad job provider backed by Arbeitnow's public job-board API.
 *
 * Read-only discovery source; no credentials, no submission path,
 * 30-day freshness filter, in-process 6h cache. Arbeitnow lists both
 * remote and on-site European/global postings; the downstream
 * eligibility / location layer is responsible for filtering for
 * Wasif's geography.
 */
export class ArbeitnowProvider implements JobProvider {
  readonly id = "arbeitnow" as const;
  readonly displayName = "Arbeitnow";
  private cache: CacheEntry | null = null;

  constructor(private readonly cfg: ProviderConfig) {}

  get mode() {
    return this.cfg.mode;
  }
  get liveBoardSlug() {
    return null;
  }

  async describeState(): Promise<{ state: JobProviderState; notes: string }> {
    if (this.cfg.mode === "fixture") {
      return {
        state: "fixture-only",
        notes:
          "Fixture mode. Broad Arbeitnow discovery is disabled; no upstream calls.",
      };
    }
    return {
      state: "ready",
      notes:
        "Live mode against Arbeitnow public job-board API. No company " +
        "slugs are configured; listings are filtered to the last 30 days.",
    };
  }

  async listJobs(limit: number): Promise<ProviderListResult> {
    if (this.cfg.mode === "fixture") {
      return {
        listings: [],
        liveFetchUsed: false,
        fetchNote: "Fixture mode (no upstream call).",
      };
    }
    try {
      const listings = await this.loadListings();
      const fresh = filterFresh(listings, new Date());
      return {
        listings: fresh.slice(0, Math.max(1, limit)),
        liveFetchUsed: true,
        fetchNote:
          `Live Arbeitnow broad discovery, ${fresh.length} listings after ` +
          `${ARBEITNOW_MAX_AGE_DAYS}-day freshness filter.`,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.name : "unknown";
      return {
        listings: [],
        liveFetchUsed: false,
        fetchNote: `Live Arbeitnow broad discovery failed (${reason}); no fallback fixtures for broad discovery.`,
      };
    }
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    if (this.cfg.mode === "fixture") return null;
    const listings = await this.loadListings();
    const listing = filterFresh(listings, new Date()).find(
      (j) => j.externalId === externalId,
    );
    if (!listing) return null;
    return {
      detail: {
        ...listing,
        descriptionMarkdown: listing.summary,
        descriptionHtml: "",
        customQuestions: [],
        hasApplyUrl: Boolean(listing.applyUrl),
        responsibilities: [],
        requirements: [],
      },
      liveFetchUsed: true,
      fetchNote: "Live Arbeitnow detail from cached listing.",
    };
  }

  async submitApplication(
    _input: ProviderSubmitInput,
  ): Promise<ProviderSubmitOutcome> {
    return {
      ok: false,
      httpStatus: null,
      endpointShape: "arbeitnow:external-apply",
      reason:
        "Arbeitnow is a discovery source only; application submission must use the linked posting.",
    };
  }

  private async loadListings(): Promise<JobListing[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < ARBEITNOW_CACHE_TTL_MS) {
      return this.cache.listings;
    }
    const data = await fetchJson(ARBEITNOW_ENDPOINT, this.cfg);
    const listings = toListings(data, new Date(now));
    this.cache = { fetchedAt: now, listings };
    return listings;
  }
}

interface ArbeitnowResponse {
  data?: ArbeitnowJob[];
}

interface ArbeitnowJob {
  slug?: string;
  company_name?: string;
  title?: string;
  description?: string;
  remote?: boolean;
  url?: string;
  tags?: string[];
  job_types?: string[];
  location?: string;
  created_at?: number | string;
}

function toListings(data: unknown, now: Date): JobListing[] {
  const root = data as ArbeitnowResponse;
  if (!Array.isArray(root.data)) return [];
  return root.data
    .map((j) => toListing(j, now))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: ArbeitnowJob, now: Date): JobListing | null {
  if (!j.slug || !j.title || !j.company_name) return null;
  const url = sanitizeUrl(j.url);
  if (!url) return null;
  const postedAt = parsePostedAt(j.created_at);
  if (!postedAt || isOlderThan(postedAt, now, ARBEITNOW_MAX_AGE_DAYS)) return null;
  const tags = Array.isArray(j.tags)
    ? j.tags.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
  const description = stripHtml(j.description ?? "");
  const summary = truncate(
    description || tags.join(", ") || "Job listing from Arbeitnow.",
  );
  const isRemote = j.remote === true;
  const baseLocation =
    typeof j.location === "string" && j.location.trim().length > 0
      ? j.location.trim()
      : null;
  const location = isRemote
    ? baseLocation
      ? `Remote - ${baseLocation}`
      : "Remote"
    : baseLocation ?? "Unspecified";
  return {
    id: `arbeitnow:${j.slug}`,
    provider: "arbeitnow",
    externalId: j.slug,
    title: j.title,
    company: j.company_name,
    location,
    team: tags[0] ?? null,
    employmentType:
      Array.isArray(j.job_types) && typeof j.job_types[0] === "string"
        ? j.job_types[0]
        : null,
    url,
    applyUrl: url,
    postedAt: postedAt.toISOString(),
    summary,
    compensation: null,
    fixture: false,
  };
}

function parsePostedAt(raw: number | string | undefined): Date | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Arbeitnow publishes `created_at` as a unix epoch in seconds.
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw === "string" && raw.length > 0) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      const ms = asNum < 10_000_000_000 ? asNum * 1000 : asNum;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d;
    }
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function isOlderThan(date: Date, now: Date, days: number): boolean {
  return now.getTime() - date.getTime() > days * 24 * 60 * 60 * 1000;
}

function filterFresh(listings: JobListing[], now: Date): JobListing[] {
  return listings.filter((listing) => {
    if (!listing.postedAt) return false;
    const t = Date.parse(listing.postedAt);
    if (!Number.isFinite(t)) return false;
    return !isOlderThan(new Date(t), now, ARBEITNOW_MAX_AGE_DAYS);
  });
}

function sanitizeUrl(raw: string | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(s: string): string {
  return s.length <= 280 ? s : `${s.slice(0, 277).trimEnd()}...`;
}
