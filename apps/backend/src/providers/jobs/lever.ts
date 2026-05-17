import type {
  JobCompensation,
  JobDetail,
  JobListing,
  JobProviderState,
} from "@waz/contracts";

import { fetchJson } from "./_fetch.js";
import {
  LEVER_DEMO_PUBLIC_COMPANY,
  LEVER_FIXTURE_DETAILS,
  LEVER_FIXTURE_LISTINGS,
} from "./fixtures/lever.js";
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
        `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
      const data = await fetchJson(url, this.cfg);
      return toListings(data, slug);
    });
    if (outcome.listings.length === 0) {
      return fixtureList(limit, `No live listings (${outcome.note}); using fixtures.`);
    }
    return {
      listings: outcome.listings,
      liveFetchUsed: outcome.anyLive,
      fetchNote: `Live Lever companies [${outcome.note}], ${outcome.listings.length} postings.`,
    };
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    const { slug: stampedSlug, id } = parseStampedExternalId(externalId);
    const slug = stampedSlug ?? this.cfg.liveBoardSlug;
    const fixture =
      LEVER_FIXTURE_DETAILS[externalId] ??
      LEVER_FIXTURE_DETAILS[id] ??
      null;
    if (this.cfg.mode === "fixture" || !slug) {
      if (!fixture) return null;
      return { detail: fixture, liveFetchUsed: false, fetchNote: "Fixture detail." };
    }
    // Lever's public detail endpoint is the same listing endpoint with
    // `?id=` filter (the API doesn't expose a per-posting detail GET).
    const url =
      `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}/` +
      `${encodeURIComponent(id)}?mode=json`;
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

  /**
   * Real provider POST (ADR-0017). Targets Lever's
   * embedding-intended apply endpoint:
   *
   *   POST https://jobs.lever.co/{company}/{posting_id}/apply
   *
   * Lever's public posting page form posts here with multipart
   * fields `name`, `email`, `phone`, `org`, `urls[LinkedIn]`,
   * `urls[Other]`, `resume`, `coverLetter`, plus
   * `cards[<id>][field<n>]` for the posting's custom-question
   * answers. We send the conservative shape; unrecognised fields
   * are dropped server-side without rejecting the submission.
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
        endpointShape: "lever:embedded-apply",
        reason: "No Lever company slug configured; cannot route POST.",
      };
    }
    const c = normalizeContact(input.contact);
    const fields: MultipartField[] = [
      { name: "name", value: c.fullName || `${c.firstName} ${c.lastName}`.trim() },
      { name: "email", value: c.email },
    ];
    if (c.phone) fields.push({ name: "phone", value: c.phone });
    if (c.location) fields.push({ name: "location", value: c.location });
    if (c.linkedinUrl) fields.push({ name: "urls[LinkedIn]", value: c.linkedinUrl });
    if (c.githubUrl) fields.push({ name: "urls[GitHub]", value: c.githubUrl });
    if (c.portfolioUrl) fields.push({ name: "urls[Portfolio]", value: c.portfolioUrl });
    const resumeBlob = resumeAsBlob(input.resume.bytes, input.resume.ref);
    if (resumeBlob) {
      fields.push({
        name: "resume",
        value: resumeBlob.blob,
        filename: resumeBlob.filename,
      });
    } else if (input.resume.ref?.webViewLink) {
      fields.push({ name: "urls[Resume]", value: input.resume.ref.webViewLink });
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
        (questionId) => `additional[${questionId}]`,
      ),
    );
    const url =
      `https://jobs.lever.co/${encodeURIComponent(slug)}/` +
      `${encodeURIComponent(id)}/apply`;
    return postMultipart(url, fields, this.cfg, "lever:embedded-apply");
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
    applyUrl: p.applyUrl ?? leverApplyUrl(p.hostedUrl),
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
    // Lever serves real HTML in `description` (single-encoded).
    // Pass it through; the frontend sanitizer is the gate.
    descriptionHtml: p.description ?? "",
    customQuestions: [],
    hasApplyUrl: Boolean(p.applyUrl ?? p.hostedUrl),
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

function leverApplyUrl(hostedUrl: string): string {
  try {
    const parsed = new URL(hostedUrl);
    if (parsed.pathname.endsWith("/apply")) return parsed.toString();
    parsed.pathname = parsed.pathname.replace(/\/$/, "") + "/apply";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return hostedUrl.endsWith("/apply") ? hostedUrl : `${hostedUrl.replace(/\/$/, "")}/apply`;
  }
}

export const LEVER_DEFAULT_COMPANY: string = LEVER_DEMO_PUBLIC_COMPANY;
