import type {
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

const HIMALAYAS_ENDPOINT = "https://himalayas.app/jobs/api";
const HIMALAYAS_MAX_AGE_DAYS = 30;
const HIMALAYAS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CacheEntry {
  fetchedAt: number;
  listings: JobListing[];
}

/**
 * Broad remote-job provider backed by Himalayas' public no-auth API.
 *
 * Read-only discovery source; no credentials, no submission path,
 * 30-day freshness filter, in-process 6h cache. Hands rows to the
 * canonical / dedup / ranking pipeline every other provider uses.
 */
export class HimalayasProvider implements JobProvider {
  readonly id = "himalayas" as const;
  readonly displayName = "Himalayas";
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
          "Fixture mode. Broad Himalayas discovery is disabled; no upstream calls.",
      };
    }
    return {
      state: "ready",
      notes:
        "Live mode against Himalayas public remote-jobs API. No company " +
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
          `Live Himalayas broad discovery, ${fresh.length} listings after ` +
          `${HIMALAYAS_MAX_AGE_DAYS}-day freshness filter.`,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.name : "unknown";
      return {
        listings: [],
        liveFetchUsed: false,
        fetchNote: `Live Himalayas broad discovery failed (${reason}); no fallback fixtures for broad discovery.`,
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
      fetchNote: "Live Himalayas detail from cached listing.",
    };
  }

  async submitApplication(
    _input: ProviderSubmitInput,
  ): Promise<ProviderSubmitOutcome> {
    return {
      ok: false,
      httpStatus: null,
      endpointShape: "himalayas:external-apply",
      reason:
        "Himalayas is a discovery source only; application submission must use the linked posting.",
    };
  }

  private async loadListings(): Promise<JobListing[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < HIMALAYAS_CACHE_TTL_MS) {
      return this.cache.listings;
    }
    const data = await fetchJson(HIMALAYAS_ENDPOINT, this.cfg);
    const listings = toListings(data, new Date(now));
    this.cache = { fetchedAt: now, listings };
    return listings;
  }
}

interface HimalayasResponse {
  jobs?: HimalayasJob[];
}

interface HimalayasJob {
  guid?: string | number;
  title?: string;
  companyName?: string;
  applicationLink?: string;
  pubDate?: string;
  categories?: string[];
  locationRestrictions?: string[];
  description?: string;
  excerpt?: string;
  seniority?: string[];
  employmentType?: string;
}

function toListings(data: unknown, now: Date): JobListing[] {
  const root = data as HimalayasResponse;
  if (!Array.isArray(root.jobs)) return [];
  return root.jobs
    .map((j) => toListing(j, now))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: HimalayasJob, now: Date): JobListing | null {
  if (!j.title || !j.companyName) return null;
  const externalId = pickExternalId(j);
  if (!externalId) return null;
  const url = sanitizeUrl(j.applicationLink);
  if (!url) return null;
  const postedAt = parsePostedAt(j.pubDate);
  if (!postedAt || isOlderThan(postedAt, now, HIMALAYAS_MAX_AGE_DAYS)) {
    return null;
  }
  const description = stripHtml(j.description ?? j.excerpt ?? "");
  const tags = (j.categories ?? []).filter(
    (s): s is string => typeof s === "string" && s.length > 0,
  );
  const summary = truncate(
    description || tags.join(", ") || "Remote role from Himalayas.",
  );
  return {
    id: `himalayas:${externalId}`,
    provider: "himalayas",
    externalId,
    title: j.title,
    company: j.companyName,
    location: formatLocation(j.locationRestrictions),
    team: tags[0] ?? null,
    employmentType: j.employmentType ?? null,
    url,
    applyUrl: url,
    postedAt: postedAt.toISOString(),
    summary,
    compensation: null,
    fixture: false,
  };
}

function pickExternalId(j: HimalayasJob): string | null {
  if (j.guid !== undefined && j.guid !== null && String(j.guid).length > 0) {
    return String(j.guid);
  }
  if (j.applicationLink) {
    return j.applicationLink;
  }
  return null;
}

function formatLocation(restrictions: string[] | undefined): string {
  if (!Array.isArray(restrictions) || restrictions.length === 0) return "Remote";
  const joined = restrictions
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .join(", ");
  return joined.length > 0 ? `Remote - ${joined}` : "Remote";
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
    return !isOlderThan(new Date(t), now, HIMALAYAS_MAX_AGE_DAYS);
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
