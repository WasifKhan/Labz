import type {
  JobCompensation,
  JobListing,
  JobProviderState,
} from "@waz/contracts";

import { fetchJson } from "./_fetch.js";
import type {
  JobProvider,
  ProviderConfig,
  ProviderDetailResult,
  ProviderListResult,
  ProviderSubmitInput,
  ProviderSubmitOutcome,
} from "./types.js";

const JOBICY_ENDPOINT = "https://jobicy.com/api/v3/remote-jobs";
const JOBICY_MAX_AGE_DAYS = 30;
const JOBICY_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CacheEntry {
  fetchedAt: number;
  listings: JobListing[];
}

/**
 * Broad remote-job provider backed by Jobicy's public v3 API.
 *
 * Read-only discovery source; no credentials, no submission path,
 * 30-day freshness filter, in-process 6h cache. Hands rows to the
 * canonical / dedup / ranking pipeline every other provider uses.
 */
export class JobicyProvider implements JobProvider {
  readonly id = "jobicy" as const;
  readonly displayName = "Jobicy";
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
          "Fixture mode. Broad Jobicy discovery is disabled; no upstream calls.",
      };
    }
    return {
      state: "ready",
      notes:
        "Live mode against Jobicy public v3 remote-jobs API. No company " +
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
          `Live Jobicy broad discovery, ${fresh.length} listings after ` +
          `${JOBICY_MAX_AGE_DAYS}-day freshness filter.`,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.name : "unknown";
      return {
        listings: [],
        liveFetchUsed: false,
        fetchNote: `Live Jobicy broad discovery failed (${reason}); no fallback fixtures for broad discovery.`,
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
      fetchNote: "Live Jobicy detail from cached listing.",
    };
  }

  async submitApplication(
    _input: ProviderSubmitInput,
  ): Promise<ProviderSubmitOutcome> {
    return {
      ok: false,
      httpStatus: null,
      endpointShape: "jobicy:external-apply",
      reason:
        "Jobicy is a discovery source only; application submission must use the linked posting.",
    };
  }

  private async loadListings(): Promise<JobListing[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < JOBICY_CACHE_TTL_MS) {
      return this.cache.listings;
    }
    const data = await fetchJson(JOBICY_ENDPOINT, this.cfg);
    const listings = toListings(data, new Date(now));
    this.cache = { fetchedAt: now, listings };
    return listings;
  }
}

interface JobicyResponse {
  jobs?: JobicyJob[];
}

interface JobicyJob {
  id?: number | string;
  url?: string;
  jobSlug?: string;
  jobTitle?: string;
  companyName?: string;
  jobIndustry?: string[] | string;
  jobType?: string[] | string;
  jobGeo?: string;
  jobLevel?: string;
  jobExcerpt?: string;
  jobDescription?: string;
  pubDate?: string;
  annualSalaryMin?: number | string;
  annualSalaryMax?: number | string;
  salaryCurrency?: string;
}

function toListings(data: unknown, now: Date): JobListing[] {
  const root = data as JobicyResponse;
  if (!Array.isArray(root.jobs)) return [];
  return root.jobs
    .map((j) => toListing(j, now))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: JobicyJob, now: Date): JobListing | null {
  if (j.id === undefined || !j.jobTitle || !j.companyName) return null;
  const url = sanitizeUrl(j.url);
  if (!url) return null;
  const postedAt = parsePostedAt(j.pubDate);
  if (!postedAt || isOlderThan(postedAt, now, JOBICY_MAX_AGE_DAYS)) return null;
  const externalId = String(j.id);
  const industries = toStringArray(j.jobIndustry);
  const description = stripHtml(j.jobDescription ?? j.jobExcerpt ?? "");
  const summary = truncate(
    description || industries.join(", ") || "Remote role from Jobicy.",
  );
  return {
    id: `jobicy:${externalId}`,
    provider: "jobicy",
    externalId,
    title: j.jobTitle,
    company: j.companyName,
    location:
      typeof j.jobGeo === "string" && j.jobGeo.length > 0
        ? `Remote - ${j.jobGeo}`
        : "Remote",
    team: industries[0] ?? null,
    employmentType: pickFirst(j.jobType),
    url,
    applyUrl: url,
    postedAt: postedAt.toISOString(),
    summary,
    compensation: compensationFromRange(
      toNumber(j.annualSalaryMin),
      toNumber(j.annualSalaryMax),
      j.salaryCurrency ?? null,
    ),
    fixture: false,
  };
}

function toStringArray(value: string[] | string | undefined): string[] {
  if (Array.isArray(value)) {
    return value.filter((s): s is string => typeof s === "string" && s.length > 0);
  }
  if (typeof value === "string" && value.length > 0) return [value];
  return [];
}

function pickFirst(value: string[] | string | undefined): string | null {
  const arr = toStringArray(value);
  return arr[0] ?? null;
}

function toNumber(raw: number | string | undefined): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parsePostedAt(raw: string | undefined): Date | null {
  if (!raw || typeof raw !== "string") return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isOlderThan(date: Date, now: Date, days: number): boolean {
  return now.getTime() - date.getTime() > days * 24 * 60 * 60 * 1000;
}

function filterFresh(listings: JobListing[], now: Date): JobListing[] {
  return listings.filter((listing) => {
    if (!listing.postedAt) return false;
    const t = Date.parse(listing.postedAt);
    if (!Number.isFinite(t)) return false;
    return !isOlderThan(new Date(t), now, JOBICY_MAX_AGE_DAYS);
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

function compensationFromRange(
  min: number | null,
  max: number | null,
  currencyRaw: string | null,
): JobCompensation | null {
  if (min == null && max == null) return null;
  const lo = min ?? max ?? null;
  const hi = max ?? min ?? null;
  if (lo == null || hi == null) return null;
  const currency = normalizeCurrency(currencyRaw);
  const symbol = currency === "USD"
    ? "$"
    : currency === "CAD"
      ? "C$"
      : currency === "EUR"
        ? "€"
        : currency === "GBP"
          ? "£"
          : "";
  const display =
    lo === hi
      ? `${symbol}${lo.toLocaleString()}`
      : `${symbol}${lo.toLocaleString()} - ${symbol}${hi.toLocaleString()}`;
  return {
    display,
    min: lo,
    max: hi,
    currency,
    period: "year",
  };
}

function normalizeCurrency(raw: string | null): JobCompensation["currency"] {
  if (!raw) return null;
  const u = raw.trim().toUpperCase();
  if (u === "USD" || u === "CAD" || u === "EUR" || u === "GBP") return u;
  return null;
}
