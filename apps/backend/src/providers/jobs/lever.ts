import type {
  JobCompensation,
  JobDetail,
  JobListing,
  JobProviderState,
} from "@waz/contracts";

import {
  LEVER_DEMO_PUBLIC_COMPANY,
  LEVER_FIXTURE_DETAILS,
  LEVER_FIXTURE_LISTINGS,
} from "./fixtures/lever.js";
import type {
  JobProvider,
  ProviderConfig,
  ProviderDetailResult,
  ProviderListResult,
} from "./types.js";

/**
 * Lever job-board provider.
 *
 * Live endpoint (read-only, public, intended for embedding):
 *   GET https://api.lever.co/v0/postings/{company}?mode=json
 *
 * Lever's public postings API does not expose typed custom questions
 * or apply-form structure, so `customQuestions` stays empty on the
 * detail payload. Submissions are NEVER performed here.
 */
export class LeverProvider implements JobProvider {
  readonly id = "lever" as const;
  readonly displayName = "Lever";

  constructor(private readonly cfg: ProviderConfig) {}

  get mode() { return this.cfg.mode; }
  get liveBoardSlug() { return this.cfg.liveBoardSlug; }

  async describeState(): Promise<{ state: JobProviderState; notes: string }> {
    if (this.cfg.mode === "fixture") {
      return {
        state: "fixture-only",
        notes:
          "Fixture mode. Bundled INVENTED postings only; no upstream calls.",
      };
    }
    if (!this.cfg.liveBoardSlug) {
      return {
        state: "fixture-only",
        notes:
          "Live mode requested but no JOB_BOARDS_LEVER_COMPANY slug " +
          "configured. Falling back to fixtures.",
      };
    }
    return {
      state: "ready",
      notes:
        `Live mode against company "${this.cfg.liveBoardSlug}". Public, ` +
        "read-only Lever postings API. No submissions are performed here.",
    };
  }

  async listJobs(limit: number): Promise<ProviderListResult> {
    if (this.cfg.mode === "fixture" || !this.cfg.liveBoardSlug) {
      return fixtureList(limit, "Fixture mode (no upstream call).");
    }
    const url =
      `https://api.lever.co/v0/postings/${encodeURIComponent(this.cfg.liveBoardSlug)}?mode=json`;
    try {
      const data = await fetchJson(url, this.cfg);
      const listings = toListings(data, this.cfg.liveBoardSlug).slice(0, limit);
      if (listings.length === 0) {
        return fixtureList(limit, "Live response had no postings; using fixtures.");
      }
      return {
        listings,
        liveFetchUsed: true,
        fetchNote: `Live Lever company "${this.cfg.liveBoardSlug}", ${listings.length} postings.`,
      };
    } catch (err) {
      return fixtureList(
        limit,
        `Live fetch failed (${summaryErr(err)}). Using fixtures.`,
      );
    }
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    const fixture = LEVER_FIXTURE_DETAILS[externalId];
    if (this.cfg.mode === "fixture" || !this.cfg.liveBoardSlug) {
      if (!fixture) return null;
      return { detail: fixture, liveFetchUsed: false, fetchNote: "Fixture detail." };
    }
    // Lever's public detail endpoint is the same listing endpoint with
    // `?id=` filter (the API doesn't expose a per-posting detail GET).
    const url =
      `https://api.lever.co/v0/postings/${encodeURIComponent(this.cfg.liveBoardSlug)}/` +
      `${encodeURIComponent(externalId)}?mode=json`;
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
      return { detail, liveFetchUsed: true, fetchNote: "Live Lever detail." };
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
    listings: LEVER_FIXTURE_LISTINGS.slice(0, Math.max(1, limit)),
    liveFetchUsed: false,
    fetchNote: note,
  };
}

interface LvPosting {
  id?: string;
  text?: string;
  hostedUrl?: string;
  applyUrl?: string;
  createdAt?: number;
  descriptionPlain?: string;
  description?: string;
  categories?: {
    location?: string;
    team?: string;
    commitment?: string;
    department?: string;
  };
  /**
   * Lever exposes structured pay on some public postings:
   * `salaryRange: { min, max, currency, interval }`. When absent we
   * fall back to the summary regex in canonical.ts.
   */
  salaryRange?: {
    min?: number;
    max?: number;
    currency?: string;
    interval?: "per-year-salary" | "per-month" | "per-hour" | "per-year-bonus";
  };
  // Lever uses `text` for title; `lists` for description bullets.
  lists?: Array<{ text?: string; content?: string }>;
}

function toListings(data: unknown, company: string): JobListing[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((p) => toListing(p as LvPosting, company))
    .filter((p): p is JobListing => p !== null);
}

function toListing(p: LvPosting, company: string): JobListing | null {
  if (!p.id || !p.text || !p.hostedUrl) return null;
  return {
    id: `lever:${p.id}`,
    provider: "lever",
    externalId: p.id,
    title: p.text,
    company,
    location: p.categories?.location ?? "—",
    team: p.categories?.team ?? p.categories?.department ?? null,
    employmentType: p.categories?.commitment ?? null,
    url: p.hostedUrl,
    postedAt: typeof p.createdAt === "number"
      ? new Date(p.createdAt).toISOString()
      : null,
    summary: summarisePlain(p.descriptionPlain ?? stripHtml(p.description ?? "")),
    compensation: extractCompensation(p.salaryRange),
    fixture: false,
  };
}

function extractCompensation(
  sr: LvPosting["salaryRange"],
): JobCompensation | null {
  if (!sr || (sr.min === undefined && sr.max === undefined)) return null;
  const period: JobCompensation["period"] =
    sr.interval === "per-year-salary" || sr.interval === "per-year-bonus"
      ? "year"
      : sr.interval === "per-month"
        ? "month"
        : sr.interval === "per-hour"
          ? "hour"
          : "unknown";
  const currency = sr.currency?.toUpperCase() ?? null;
  const min = typeof sr.min === "number" ? sr.min : null;
  const max = typeof sr.max === "number" ? sr.max : null;
  const display = formatRange(min, max, currency, period);
  return { display, min, max, currency, period };
}

function formatRange(
  min: number | null,
  max: number | null,
  currency: string | null,
  period: JobCompensation["period"],
): string {
  const sym = currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : "";
  const fmt = (n: number) =>
    n >= 1000 ? `${sym}${Math.round(n / 1000)}k` : `${sym}${n}`;
  const range =
    min !== null && max !== null && min !== max
      ? `${fmt(min)} – ${fmt(max)}`
      : fmt((min ?? max)!);
  return period === "year" ? range : `${range} / ${period}`;
}

function toDetail(data: unknown, company: string): JobDetail | null {
  const p = data as LvPosting;
  const listing = toListing(p, company);
  if (!listing) return null;
  const body =
    p.descriptionPlain ??
    stripHtml(p.description ?? "") ??
    "";
  return {
    ...listing,
    descriptionMarkdown: body,
    customQuestions: [],
    hasApplyUrl: Boolean(p.applyUrl ?? p.hostedUrl),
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

export const LEVER_DEFAULT_COMPANY: string = LEVER_DEMO_PUBLIC_COMPANY;
