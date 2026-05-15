import type {
  JobCompensation,
  JobDetail,
  JobListing,
  JobProviderState,
} from "@waz/contracts";

import {
  ASHBY_DEMO_PUBLIC_ORG,
  ASHBY_FIXTURE_DETAILS,
  ASHBY_FIXTURE_LISTINGS,
} from "./fixtures/ashby.js";
import { listAcrossBoards, parseStampedExternalId } from "./multi-board.js";
import type {
  JobProvider,
  ProviderConfig,
  ProviderDetailResult,
  ProviderListResult,
  ProviderSubmitInput,
  ProviderSubmitOutcome,
} from "./types.js";
import {
  normalizeContact,
  packCustomAnswers,
  postMultipart,
  resumeAsBlob,
  type MultipartField,
} from "./wire-submit.js";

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

  private activeSlugs(): string[] {
    if (this.cfg.liveBoardSlugs && this.cfg.liveBoardSlugs.length > 0) {
      return this.cfg.liveBoardSlugs;
    }
    return this.cfg.liveBoardSlug ? [this.cfg.liveBoardSlug] : [];
  }

  async listJobs(limit: number): Promise<ProviderListResult> {
    const slugs = this.activeSlugs();
    if (this.cfg.mode === "fixture" || slugs.length === 0) {
      return fixtureList(limit, "Fixture mode (no upstream call).");
    }
    const outcome = await listAcrossBoards(slugs, limit, async (slug) => {
      const url =
        `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
      const data = await fetchJson(url, this.cfg);
      return toListings(data, slug);
    });
    if (outcome.listings.length === 0) {
      return fixtureList(limit, `No live listings (${outcome.note}); using fixtures.`);
    }
    return {
      listings: outcome.listings,
      liveFetchUsed: outcome.anyLive,
      fetchNote: `Live Ashby orgs [${outcome.note}], ${outcome.listings.length} listings.`,
    };
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    const { slug: stampedSlug, id } = parseStampedExternalId(externalId);
    const slug = stampedSlug ?? this.cfg.liveBoardSlug;
    const fixture =
      ASHBY_FIXTURE_DETAILS[externalId] ??
      ASHBY_FIXTURE_DETAILS[id] ??
      null;
    if (this.cfg.mode === "fixture" || !slug) {
      if (!fixture) return null;
      return { detail: fixture, liveFetchUsed: false, fetchNote: "Fixture detail." };
    }
    const url =
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}` +
      `/${encodeURIComponent(id)}`;
    try {
      const data = await fetchJson(url, this.cfg);
      const detail = toDetail(data, slug);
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

  /**
   * Real provider POST (ADR-0017). Targets Ashby's public
   * application submit endpoint:
   *
   *   POST https://api.ashbyhq.com/posting-api/job-board/{org}/application
   *
   * Ashby's posting API accepts multipart/form-data with `jobId`,
   * applicant fields, and `resume` as a file. Custom answers are
   * encoded as `fieldSubmissions[{question_id}]`. No authentication
   * is sent.
   */
  async submitApplication(
    input: ProviderSubmitInput,
  ): Promise<ProviderSubmitOutcome> {
    const { slug: stampedSlug, id } = parseStampedExternalId(input.externalId);
    const slug = stampedSlug ?? this.cfg.liveBoardSlug;
    if (!slug) {
      return {
        ok: false,
        httpStatus: null,
        endpointShape: "ashby:embedded-apply",
        reason: "No Ashby org slug configured; cannot route POST.",
      };
    }
    const c = normalizeContact(input.contact);
    const fields: MultipartField[] = [
      { name: "jobId", value: id },
      { name: "name", value: c.fullName || `${c.firstName} ${c.lastName}`.trim() },
      { name: "email", value: c.email },
    ];
    if (c.phone) fields.push({ name: "phone", value: c.phone });
    if (c.location) fields.push({ name: "location", value: c.location });
    if (c.linkedinUrl) fields.push({ name: "linkedin", value: c.linkedinUrl });
    if (c.githubUrl) fields.push({ name: "github", value: c.githubUrl });
    if (c.portfolioUrl) fields.push({ name: "website", value: c.portfolioUrl });
    const resumeBlob = resumeAsBlob(input.resume.bytes, input.resume.ref);
    if (resumeBlob) {
      fields.push({
        name: "resume",
        value: resumeBlob.blob,
        filename: resumeBlob.filename,
      });
    } else if (input.resume.ref?.webViewLink) {
      fields.push({ name: "resumeUrl", value: input.resume.ref.webViewLink });
    }
    const coverBlob = resumeAsBlob(
      input.coverLetter.bytes,
      input.coverLetter.ref,
    );
    if (coverBlob) {
      fields.push({
        name: "coverLetter",
        value: coverBlob.blob,
        filename: coverBlob.filename,
      });
    }
    fields.push(
      ...packCustomAnswers(
        input.customAnswers,
        (questionId) => `fieldSubmissions[${questionId}]`,
      ),
    );
    const url =
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}/application`;
    return postMultipart(url, fields, this.cfg, "ashby:embedded-apply");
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
  /**
   * Ashby exposes pay on some boards under `compensation.tiers[*]`
   * with `{ minValue, maxValue, currency, interval }`. When absent
   * the canonical layer falls back to the summary regex.
   */
  compensation?: {
    tiers?: Array<{
      minValue?: number;
      maxValue?: number;
      currency?: string;
      interval?: string;
    }>;
  };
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
    compensation: extractCompensation(j.compensation),
    fixture: false,
  };
}

function extractCompensation(
  c: AshbyJob["compensation"],
): JobCompensation | null {
  const tier = c?.tiers?.[0];
  if (!tier || (tier.minValue === undefined && tier.maxValue === undefined)) {
    return null;
  }
  const intervalRaw = tier.interval?.toLowerCase() ?? "";
  const period: JobCompensation["period"] = intervalRaw.includes("year")
    ? "year"
    : intervalRaw.includes("month")
      ? "month"
      : intervalRaw.includes("hour")
        ? "hour"
        : "unknown";
  const currency = tier.currency?.toUpperCase() ?? null;
  const min = typeof tier.minValue === "number" ? tier.minValue : null;
  const max = typeof tier.maxValue === "number" ? tier.maxValue : null;
  const sym = currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : "";
  const fmt = (n: number) =>
    n >= 1000 ? `${sym}${Math.round(n / 1000)}k` : `${sym}${n}`;
  const range =
    min !== null && max !== null && min !== max
      ? `${fmt(min)} – ${fmt(max)}`
      : fmt((min ?? max)!);
  return {
    display: period === "year" ? range : `${range} / ${period}`,
    min,
    max,
    currency,
    period,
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
    // Ashby serves real HTML in `descriptionHtml`. Pass through;
    // the frontend sanitizer is the gate.
    descriptionHtml: j.descriptionHtml ?? "",
    customQuestions: [],
    hasApplyUrl: Boolean(j.applyLink ?? j.jobUrl),
    responsibilities: [],
    requirements: [],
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
