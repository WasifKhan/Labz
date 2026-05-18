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

const REMOTEOK_ENDPOINT = "https://remoteok.com/api";
const REMOTEOK_MAX_AGE_DAYS = 30;
const REMOTEOK_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CacheEntry {
  fetchedAt: number;
  listings: JobListing[];
}

/**
 * Broad remote-job provider backed by RemoteOK's public no-auth API.
 *
 * RemoteOK returns active remote listings across many tech companies.
 * Authorized by ADR-0038 as a secondary broad-discovery source
 * complementing Remotive. Same posture: read-only, 30-day freshness
 * filter, no submission path, no credentials.
 */
export class RemoteOkProvider implements JobProvider {
  readonly id = "remoteok" as const;
  readonly displayName = "RemoteOK";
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
          "Fixture mode. Broad RemoteOK discovery is disabled; no upstream calls.",
      };
    }
    return {
      state: "ready",
      notes:
        "Live mode against RemoteOK public remote-jobs API. No company " +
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
          `Live RemoteOK broad discovery, ${fresh.length} listings after ` +
          `${REMOTEOK_MAX_AGE_DAYS}-day freshness filter.`,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.name : "unknown";
      return {
        listings: [],
        liveFetchUsed: false,
        fetchNote: `Live RemoteOK broad discovery failed (${reason}); no fallback fixtures for broad discovery.`,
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
      fetchNote: "Live RemoteOK detail from cached listing.",
    };
  }

  async submitApplication(
    _input: ProviderSubmitInput,
  ): Promise<ProviderSubmitOutcome> {
    return {
      ok: false,
      httpStatus: null,
      endpointShape: "remoteok:external-apply",
      reason:
        "RemoteOK is a discovery source only; application submission must use the linked posting.",
    };
  }

  private async loadListings(): Promise<JobListing[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < REMOTEOK_CACHE_TTL_MS) {
      return this.cache.listings;
    }
    const data = await fetchJson(REMOTEOK_ENDPOINT, this.cfg);
    const listings = toListings(data, new Date(now));
    this.cache = { fetchedAt: now, listings };
    return listings;
  }
}

interface RemoteOkJob {
  id?: number | string;
  slug?: string;
  url?: string;
  apply_url?: string;
  position?: string;
  company?: string;
  tags?: string[];
  date?: string;
  epoch?: number;
  location?: string;
  salary_min?: number;
  salary_max?: number;
  description?: string;
}

function toListings(data: unknown, now: Date): JobListing[] {
  // RemoteOK returns an array whose first element is a "legal disclaimer"
  // pseudo-entry without an `id`. The remaining entries are real jobs.
  if (!Array.isArray(data)) return [];
  return (data as RemoteOkJob[])
    .filter((j) => j && j.id !== undefined && j.position && j.company)
    .map((j) => toListing(j, now))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: RemoteOkJob, now: Date): JobListing | null {
  if (j.id === undefined || !j.position || !j.company) return null;
  const postedAt = parsePostedAt(j);
  if (!postedAt || isOlderThan(postedAt, now, REMOTEOK_MAX_AGE_DAYS)) {
    return null;
  }
  const url = sanitizeUrl(j.url) ?? sanitizeUrl(j.apply_url);
  if (!url) return null;
  const description = stripHtml(j.description ?? "");
  const summary = truncate(description || (j.tags ?? []).join(", ") || "Remote role from RemoteOK.");
  return {
    id: `remoteok:${String(j.id)}`,
    provider: "remoteok",
    externalId: String(j.id),
    title: j.position,
    company: j.company,
    location: j.location ? `Remote - ${j.location}` : "Remote",
    team: (j.tags && j.tags[0]) ? j.tags[0] : null,
    employmentType: null,
    url,
    applyUrl: sanitizeUrl(j.apply_url) ?? url,
    postedAt: postedAt.toISOString(),
    summary,
    compensation: compensationFromRange(j.salary_min ?? null, j.salary_max ?? null),
    fixture: false,
  };
}

function parsePostedAt(j: RemoteOkJob): Date | null {
  if (j.date) {
    const d = new Date(j.date);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (typeof j.epoch === "number" && Number.isFinite(j.epoch)) {
    const d = new Date(j.epoch * 1000);
    if (!Number.isNaN(d.getTime())) return d;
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
    return !isOlderThan(new Date(t), now, REMOTEOK_MAX_AGE_DAYS);
  });
}

function sanitizeUrl(raw: string | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `https://remoteok.com${trimmed}`;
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
): JobCompensation | null {
  if (min == null && max == null) return null;
  const lo = min ?? max ?? null;
  const hi = max ?? min ?? null;
  if (lo == null || hi == null || lo <= 0) return null;
  const display = lo === hi ? `$${lo.toLocaleString()}` : `$${lo.toLocaleString()} - $${hi.toLocaleString()}`;
  return {
    display,
    min: lo,
    max: hi,
    currency: "USD",
    period: "year",
  };
}
