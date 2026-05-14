import type {
  JobDetail,
  JobListing,
  JobProviderState,
} from "@waz/contracts";

import {
  ASHBY_DEMO_PUBLIC_ORG,
  ASHBY_FIXTURE_DETAILS,
  ASHBY_FIXTURE_LISTINGS,
} from "./fixtures/ashby.js";
import type {
  JobProvider,
  ProviderConfig,
  ProviderDetailResult,
  ProviderListResult,
} from "./types.js";

/**
 * Ashby job-board provider.
 *
 * Live endpoint (read-only, public, intended for embedding):
 *   GET https://api.ashbyhq.com/posting-api/job-board/{org}
 *   GET https://api.ashbyhq.com/posting-api/job-board/{org}/job/{id}
 *
 * Provider never authenticates and never POSTs anything. Submissions
 * stay out of scope here — the service layer's stub owns them.
 */
export class AshbyProvider implements JobProvider {
  readonly id = "ashby" as const;
  readonly displayName = "Ashby";

  constructor(private readonly cfg: ProviderConfig) {}

  get mode() { return this.cfg.mode; }
  get liveBoardSlug() { return this.cfg.liveBoardSlug; }

  async describeState(): Promise<{ state: JobProviderState; notes: string }> {
    if (this.cfg.mode === "fixture") {
      return {
        state: "fixture-only",
        notes:
          "Fixture mode. Bundled INVENTED listings only; no upstream calls.",
      };
    }
    if (!this.cfg.liveBoardSlug) {
      return {
        state: "fixture-only",
        notes:
          "Live mode requested but no JOB_BOARDS_ASHBY_ORG slug configured. " +
          "Falling back to fixtures.",
      };
    }
    return {
      state: "ready",
      notes:
        `Live mode against org "${this.cfg.liveBoardSlug}". Public, ` +
        "read-only Ashby posting API. No submissions are performed here.",
    };
  }

  async listJobs(limit: number): Promise<ProviderListResult> {
    if (this.cfg.mode === "fixture" || !this.cfg.liveBoardSlug) {
      return fixtureList(limit, "Fixture mode (no upstream call).");
    }
    const url =
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(this.cfg.liveBoardSlug)}`;
    try {
      const data = await fetchJson(url, this.cfg);
      const listings = toListings(data, this.cfg.liveBoardSlug).slice(0, limit);
      if (listings.length === 0) {
        return fixtureList(limit, "Live response had no listings; using fixtures.");
      }
      return {
        listings,
        liveFetchUsed: true,
        fetchNote: `Live Ashby org "${this.cfg.liveBoardSlug}", ${listings.length} listings.`,
      };
    } catch (err) {
      return fixtureList(
        limit,
        `Live fetch failed (${summaryErr(err)}). Using fixtures.`,
      );
    }
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    const fixture = ASHBY_FIXTURE_DETAILS[externalId];
    if (this.cfg.mode === "fixture" || !this.cfg.liveBoardSlug) {
      if (!fixture) return null;
      return { detail: fixture, liveFetchUsed: false, fetchNote: "Fixture detail." };
    }
    const url =
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(this.cfg.liveBoardSlug)}` +
      `/${encodeURIComponent(externalId)}`;
    try {
      const data = await fetchJson(url, this.cfg);
      const detail = toDetail(data, this.cfg.liveBoardSlug);
      if (!detail) {
        if (!fixture) return null;
        return {
          detail: fixture,
          liveFetchUsed: false,
          fetchNote: "Live detail unparseable; using fixture.",
        };
      }
      return { detail, liveFetchUsed: true, fetchNote: "Live Ashby detail." };
    } catch (err) {
      if (!fixture) return null;
      return {
        detail: fixture,
        liveFetchUsed: false,
        fetchNote: `Live detail fetch failed (${summaryErr(err)}). Using fixture.`,
      };
    }
  }
}

function fixtureList(limit: number, note: string): ProviderListResult {
  return {
    listings: ASHBY_FIXTURE_LISTINGS.slice(0, Math.max(1, limit)),
    liveFetchUsed: false,
    fetchNote: note,
  };
}

interface AshbyResponse {
  jobs?: AshbyJob[];
  organizationName?: string;
}
interface AshbyJob {
  id?: string;
  title?: string;
  jobUrl?: string;
  applyLink?: string;
  publishedAt?: string;
  updatedAt?: string;
  descriptionHtml?: string;
  descriptionPlain?: string;
  department?: string;
  team?: string;
  location?: string;
  locationName?: string;
  employmentType?: string;
}

function toListings(data: unknown, org: string): JobListing[] {
  const root = data as AshbyResponse;
  const jobs = root?.jobs ?? [];
  return jobs
    .map((j) => toListing(j, root.organizationName ?? org))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: AshbyJob, company: string): JobListing | null {
  if (!j.id || !j.title || !j.jobUrl) return null;
  return {
    id: `ashby:${j.id}`,
    provider: "ashby",
    externalId: j.id,
    title: j.title,
    company,
    location: j.location ?? j.locationName ?? "—",
    team: j.team ?? j.department ?? null,
    employmentType: j.employmentType ?? null,
    url: j.jobUrl,
    postedAt: j.publishedAt ?? j.updatedAt ?? null,
    summary: summarisePlain(
      j.descriptionPlain ?? stripHtml(j.descriptionHtml ?? ""),
    ),
    fixture: false,
  };
}

function toDetail(data: unknown, company: string): JobDetail | null {
  // Some Ashby variants wrap detail in `{ job: { … } }`.
  const root = data as { job?: AshbyJob } & AshbyJob;
  const j = root.job ?? root;
  const listing = toListing(j, company);
  if (!listing) return null;
  return {
    ...listing,
    descriptionMarkdown:
      j.descriptionPlain ?? stripHtml(j.descriptionHtml ?? "") ?? "",
    customQuestions: [],
    hasApplyUrl: Boolean(j.applyLink ?? j.jobUrl),
  };
}

function summarisePlain(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 280 ? `${t.slice(0, 277)}…` : t;
}

function stripHtml(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function summaryErr(err: unknown): string {
  return err instanceof Error ? err.name : "unknown";
}

async function fetchJson(url: string, cfg: ProviderConfig): Promise<unknown> {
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

export const ASHBY_DEFAULT_ORG: string = ASHBY_DEMO_PUBLIC_ORG;
