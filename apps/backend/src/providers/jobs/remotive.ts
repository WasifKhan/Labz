import type {
  JobCompensation,
  JobDetail,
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

const REMOTIVE_ENDPOINT = "https://remotive.com/api/remote-jobs";
const REMOTIVE_MAX_AGE_DAYS = 30;
const REMOTIVE_FETCH_LIMIT = 500;
const REMOTIVE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CacheEntry {
  fetchedAt: number;
  listings: JobListing[];
}

/**
 * Broad remote-job provider backed by Remotive's public no-auth API.
 *
 * Remotive returns active remote listings across companies, sorted by
 * publication date. We keep only postings published in the last 30 days
 * before handing rows to the canonical/ranking layer.
 */
export class RemotiveProvider implements JobProvider {
  readonly id = "remotive" as const;
  readonly displayName = "Remotive";
  private cache: CacheEntry | null = null;

  constructor(private readonly cfg: ProviderConfig) {}

  get mode() { return this.cfg.mode; }
  get liveBoardSlug() { return null; }

  async describeState(): Promise<{ state: JobProviderState; notes: string }> {
    if (this.cfg.mode === "fixture") {
      return {
        state: "fixture-only",
        notes:
          "Fixture mode. Broad Remotive discovery is disabled; no upstream calls.",
      };
    }
    return {
      state: "ready",
      notes:
        "Live mode against Remotive public remote-jobs API. No company slugs " +
        "are configured; listings are filtered to the last 30 days.",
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
          `Live Remotive broad discovery, ${fresh.length} listings after ` +
          `${REMOTIVE_MAX_AGE_DAYS}-day freshness filter.`,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.name : "unknown";
      return {
        listings: [],
        liveFetchUsed: false,
        fetchNote: `Live Remotive broad discovery failed (${reason}); no fallback fixtures for broad discovery.`,
      };
    }
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    if (this.cfg.mode === "fixture") return null;
    const listings = await this.loadListings();
    const listing = filterFresh(listings, new Date()).find((j) => j.externalId === externalId);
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
      fetchNote: "Live Remotive detail from cached listing.",
    };
  }

  async submitApplication(
    _input: ProviderSubmitInput,
  ): Promise<ProviderSubmitOutcome> {
    return {
      ok: false,
      httpStatus: null,
      endpointShape: "remotive:external-apply",
      reason:
        "Remotive is a discovery source only; application submission must use the linked posting.",
    };
  }

  private async loadListings(): Promise<JobListing[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < REMOTIVE_CACHE_TTL_MS) {
      return this.cache.listings;
    }
    const url = `${REMOTIVE_ENDPOINT}?limit=${REMOTIVE_FETCH_LIMIT}`;
    const data = await fetchJson(url, this.cfg);
    const listings = toListings(data, new Date(now));
    this.cache = { fetchedAt: now, listings };
    return listings;
  }
}

interface RemotiveResponse {
  jobs?: RemotiveJob[];
}

interface RemotiveJob {
  id?: number | string;
  url?: string;
  title?: string;
  company_name?: string;
  category?: string;
  job_type?: string;
  publication_date?: string;
  candidate_required_location?: string;
  salary?: string;
  description?: string;
}

function toListings(data: unknown, now: Date): JobListing[] {
  const root = data as RemotiveResponse;
  if (!Array.isArray(root.jobs)) return [];
  return root.jobs
    .map((j) => toListing(j, now))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: RemotiveJob, now: Date): JobListing | null {
  if (j.id === undefined || !j.url || !j.title || !j.company_name) return null;
  const postedAt = parsePostedAt(j.publication_date);
  if (!postedAt || isOlderThan(postedAt, now, REMOTIVE_MAX_AGE_DAYS)) return null;
  const description = stripHtml(j.description ?? "");
  const summary = truncate(description || j.category || "Remote role from Remotive.");
  return {
    id: `remotive:${String(j.id)}`,
    provider: "remotive",
    externalId: String(j.id),
    title: j.title,
    company: j.company_name,
    location: j.candidate_required_location
      ? `Remote - ${j.candidate_required_location}`
      : "Remote",
    team: j.category ?? null,
    employmentType: normalizeJobType(j.job_type),
    url: j.url,
    applyUrl: j.url,
    postedAt: postedAt.toISOString(),
    summary,
    compensation: compensationFromSalary(j.salary ?? null),
    fixture: false,
  };
}

function parsePostedAt(raw: string | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw.endsWith("Z") ? raw : `${raw}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isOlderThan(date: Date, now: Date, days: number): boolean {
  return now.getTime() - date.getTime() > days * 24 * 60 * 60 * 1000;
}

function filterFresh(listings: JobListing[], now: Date): JobListing[] {
  return listings.filter((listing) => {
    const postedAt = parsePostedAt(listing.postedAt ?? undefined);
    return postedAt !== null && !isOlderThan(postedAt, now, REMOTIVE_MAX_AGE_DAYS);
  });
}

function normalizeJobType(raw: string | undefined): string | null {
  if (!raw) return null;
  return raw.replace(/_/g, " ");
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

function compensationFromSalary(raw: string | null): JobCompensation | null {
  if (!raw || raw.trim().length === 0) return null;
  const display = raw.trim();
  const parsed = parseSalaryRange(display);
  return {
    display,
    min: parsed?.min ?? null,
    max: parsed?.max ?? null,
    currency: parsed?.currency ?? null,
    period: parsed?.period ?? "unknown",
  };
}

function parseSalaryRange(raw: string): {
  min: number | null;
  max: number | null;
  currency: JobCompensation["currency"];
  period: JobCompensation["period"];
} | null {
  const values = extractSalaryValues(raw);
  if (values.length === 0) return null;
  const min = values.length > 1 ? Math.min(...values) : values[0]!;
  const max = values.length > 1 ? Math.max(...values) : values[0]!;
  return {
    min,
    max,
    currency: detectCurrency(raw),
    period: detectPeriod(raw),
  };
}

function extractSalaryValues(raw: string): number[] {
  const normalized = raw
    .replace(/(\d),(\d)(?=\s*k\b)/gi, "$1.$2")
    .replace(/,/g, "");
  const matches = [...normalized.matchAll(/(?:[$€£]|CAD|USD|EUR|GBP)?\s*(\d+(?:\.\d+)?)\s*(k)?/gi)];
  const hasK = /\bk\b/i.test(normalized);
  return matches
    .map((match) => {
      const value = Number(match[1]);
      if (!Number.isFinite(value) || value <= 0) return null;
      const scaled = match[2] || (hasK && value < 1000) ? value * 1000 : value;
      return scaled >= 10 ? Math.round(scaled) : null;
    })
    .filter((value): value is number => value !== null);
}

function detectCurrency(raw: string): JobCompensation["currency"] {
  if (/\bCAD\b|C\$/i.test(raw)) return "CAD";
  if (/\bEUR\b|€/i.test(raw)) return "EUR";
  if (/\bGBP\b|£/i.test(raw)) return "GBP";
  if (/\bUSD\b|US\$|\$/i.test(raw)) return "USD";
  return null;
}

function detectPeriod(raw: string): JobCompensation["period"] {
  if (/\b(hour|hourly|hr)\b|\/\s*h(?:ou)?r?/i.test(raw)) return "hour";
  if (/\b(month|monthly|mo)\b|\/\s*mo(?:nth)?/i.test(raw)) return "month";
  if (/\b(year|yearly|annual|annually|yr)\b|\/\s*y(?:ea)?r?/i.test(raw)) return "year";
  return "year";
}
