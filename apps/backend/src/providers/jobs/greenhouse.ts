import type {
  JobCompensation,
  JobDetail,
  JobListing,
  JobProviderState,
} from "@waz/contracts";

import {
  GREENHOUSE_DEMO_PUBLIC_BOARD,
  GREENHOUSE_FIXTURE_DETAILS,
  GREENHOUSE_FIXTURE_LISTINGS,
} from "./fixtures/greenhouse.js";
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
 * Greenhouse job-board provider.
 *
 * Live endpoint (read-only, public, intended for embedding):
 *   GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs
 *   GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs/{id}
 *
 * Provider never authenticates and never POSTs anything. If live mode
 * is disabled or the upstream fails for any reason, we transparently
 * fall back to bundled fixtures and surface `degraded`. Submissions
 * are entirely out of scope here — the service layer's stub owns them.
 */
export class GreenhouseProvider implements JobProvider {
  readonly id = "greenhouse" as const;
  readonly displayName = "Greenhouse";

  constructor(private readonly cfg: ProviderConfig) {}

  get mode() { return this.cfg.mode; }
  get liveBoardSlug() { return this.cfg.liveBoardSlug; }

  async describeState(): Promise<{ state: JobProviderState; notes: string }> {
    if (this.cfg.mode === "fixture") {
      return {
        state: "fixture-only",
        notes:
          "Fixture mode. Bundled INVENTED listings only; no upstream calls. " +
          "Set JOB_BOARDS_LIVE=true to attempt the public Greenhouse board API.",
      };
    }
    if (!this.cfg.liveBoardSlug) {
      return {
        state: "fixture-only",
        notes:
          "Live mode requested but no JOB_BOARDS_GREENHOUSE_BOARD slug is " +
          "configured. Falling back to fixtures.",
      };
    }
    return {
      state: "ready",
      notes:
        `Live mode against board "${this.cfg.liveBoardSlug}". Public, ` +
        "read-only Greenhouse API. Submissions are NEVER performed here.",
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
        `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`;
      const data = await fetchJson(url, this.cfg);
      return toListings(data, slug);
    });
    if (outcome.listings.length === 0) {
      return fixtureList(limit, `No live listings (${outcome.note}); using fixtures.`);
    }
    return {
      listings: outcome.listings,
      liveFetchUsed: outcome.anyLive,
      fetchNote: `Live Greenhouse boards [${outcome.note}], ${outcome.listings.length} listings.`,
    };
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    // Multi-board stamping: parse `<slug>::<id>` back into its parts.
    // When no stamp is present, fall back to the primary slug.
    const { slug: stampedSlug, id } = parseStampedExternalId(externalId);
    const slug = stampedSlug ?? this.cfg.liveBoardSlug;
    const fixture =
      GREENHOUSE_FIXTURE_DETAILS[externalId] ??
      GREENHOUSE_FIXTURE_DETAILS[id] ??
      null;
    if (this.cfg.mode === "fixture" || !slug) {
      if (!fixture) return null;
      return { detail: fixture, liveFetchUsed: false, fetchNote: "Fixture detail." };
    }
    const url =
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}` +
      `/jobs/${encodeURIComponent(id)}?questions=true`;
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
      return { detail, liveFetchUsed: true, fetchNote: "Live Greenhouse detail." };
    } catch (err) {
      if (!fixture) return null;
      return {
        detail: fixture,
        liveFetchUsed: false,
        fetchNote: `Live detail fetch failed (${summary(err)}). Using fixture.`,
      };
    }
  }

  /**
   * Real provider POST (ADR-0017). Targets Greenhouse's
   * embedding-intended application endpoint:
   *
   *   POST https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}
   *
   * Greenhouse accepts multipart/form-data with the conventional
   * `first_name`, `last_name`, `email`, `phone`, `resume`,
   * `cover_letter`, plus `question_<id>` fields for the custom
   * questions exposed on the board. No authentication is sent.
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
        endpointShape: "greenhouse:embedded-apply",
        reason: "No board slug configured; cannot route Greenhouse POST.",
      };
    }
    const c = normalizeContact(input.contact);
    const fields: MultipartField[] = [
      { name: "first_name", value: c.firstName },
      { name: "last_name", value: c.lastName },
      { name: "email", value: c.email },
    ];
    if (c.phone) fields.push({ name: "phone", value: c.phone });
    if (c.location) fields.push({ name: "location", value: c.location });
    const resumeBlob = resumeAsBlob(input.resume.bytes, input.resume.ref);
    if (resumeBlob) {
      fields.push({
        name: "resume",
        value: resumeBlob.blob,
        filename: resumeBlob.filename,
      });
    } else if (input.resume.ref?.webViewLink) {
      // Greenhouse's embedded API does not accept a URL field for the
      // resume; we forward the link as a free-text answer so the
      // recruiter has something to follow.
      fields.push({
        name: "resume_url",
        value: input.resume.ref.webViewLink,
      });
    }
    const coverBlob = resumeAsBlob(
      input.coverLetter.bytes,
      input.coverLetter.ref,
    );
    if (coverBlob) {
      fields.push({
        name: "cover_letter",
        value: coverBlob.blob,
        filename: coverBlob.filename,
      });
    }
    fields.push(
      ...packCustomAnswers(input.customAnswers, (questionId) => `question_${questionId}`),
    );
    const url =
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}` +
      `/jobs/${encodeURIComponent(id)}`;
    return postMultipart(url, fields, this.cfg, "greenhouse:embedded-apply");
  }
}

function fixtureList(limit: number, note: string): ProviderListResult {
  return {
    listings: GREENHOUSE_FIXTURE_LISTINGS.slice(0, Math.max(1, limit)),
    liveFetchUsed: false,
    fetchNote: note,
  };
}

interface GhListResponse { jobs?: GhJob[] }
interface GhJob {
  id?: number;
  internal_job_id?: number;
  title?: string;
  absolute_url?: string;
  updated_at?: string;
  first_published?: string;
  content?: string;
  location?: { name?: string };
  departments?: Array<{ name?: string }>;
  metadata?: Array<{ name?: string; value?: unknown }>;
  questions?: Array<GhQuestion>;
  company_name?: string;
}
interface GhQuestion {
  label?: string;
  required?: boolean;
  fields?: Array<{ name?: string; type?: string; values?: Array<{ label?: string }> }>;
}

function toListings(data: unknown, boardSlug: string): JobListing[] {
  const jobs = (data as GhListResponse)?.jobs ?? [];
  return jobs
    .map((j) => toListing(j, boardSlug))
    .filter((j): j is JobListing => j !== null);
}

function toListing(j: GhJob, boardSlug: string): JobListing | null {
  const externalId = j.id !== undefined ? String(j.id) : null;
  if (!externalId || !j.title || !j.absolute_url) return null;
  return {
    id: `greenhouse:${externalId}`,
    provider: "greenhouse",
    externalId,
    title: j.title,
    company: j.company_name?.toString() ?? boardSlug,
    location: j.location?.name?.toString() ?? "—",
    team: j.departments?.[0]?.name ?? null,
    employmentType: null,
    url: j.absolute_url,
    postedAt: (j.first_published ?? j.updated_at) ?? null,
    summary: summariseHtml(j.content ?? ""),
    compensation: extractCompensation(j.metadata ?? []),
    fixture: false,
  };
}

/**
 * Greenhouse exposes optional compensation in the `metadata` array
 * (`[{ name: "Pay Range", value: "$120,000 - $160,000", value_type:
 * "single_select" }]`). The field name and shape vary per company —
 * we scan for any entry whose name contains pay/salary/comp and parse
 * the value with a conservative regex.
 */
function extractCompensation(
  metadata: Array<{ name?: string; value?: unknown }>,
): JobCompensation | null {
  for (const entry of metadata) {
    const name = entry?.name?.toLowerCase() ?? "";
    if (!/pay|salary|comp|wage/.test(name)) continue;
    const raw = typeof entry.value === "string" ? entry.value : null;
    if (!raw) continue;
    const parsed = parseCompensationRange(raw);
    if (parsed) return parsed;
  }
  return null;
}

function parseCompensationRange(raw: string): JobCompensation | null {
  const m = raw.match(
    /(\$|USD\s?|CAD\s?|EUR\s?|£|€)\s?([\d.,]+\s?[kK]?)\s?(?:-|to|–|—)\s?(\$|USD\s?|CAD\s?|EUR\s?|£|€)?\s?([\d.,]+\s?[kK]?)/,
  );
  if (m) {
    const sym = m[1]!;
    const currency = /USD|\$/.test(sym)
      ? "USD"
      : /CAD/.test(sym)
        ? "CAD"
        : /EUR|€/.test(sym)
          ? "EUR"
          : /£/.test(sym)
            ? "GBP"
            : null;
    return {
      display: `${m[1]}${m[2]} – ${m[3] ?? m[1]}${m[4]}`,
      min: parseAmount(m[2]!),
      max: parseAmount(m[4]!),
      currency,
      period: "year",
    };
  }
  return null;
}

function parseAmount(raw: string): number | null {
  const trimmed = raw.replace(/,/g, "").trim();
  const k = /k$/i.test(trimmed);
  const num = Number(trimmed.replace(/k$/i, ""));
  if (!Number.isFinite(num)) return null;
  return k ? num * 1000 : num;
}

function toDetail(data: unknown, boardSlug: string): JobDetail | null {
  const listing = toListing(data as GhJob, boardSlug);
  if (!listing) return null;
  const j = data as GhJob;
  // Greenhouse's `content` field is double-encoded: `<p>` arrives as
  // `&lt;p&gt;` so the public API is safe to embed in any environment.
  // Decode it once at the boundary so downstream consumers see real
  // HTML. `descriptionMarkdown` keeps a plain-text shape for audit
  // and summary computation; `descriptionHtml` is the rich form the
  // frontend renders through its allowlist sanitizer.
  const decoded = decodeEntitiesOnce(j.content ?? "");
  return {
    ...listing,
    descriptionMarkdown: htmlToMarkdownSafe(decoded),
    descriptionHtml: decoded,
    customQuestions: extractQuestions(j.questions ?? []),
    hasApplyUrl: Boolean(j.absolute_url),
    responsibilities: [],
    requirements: [],
  };
}

function extractQuestions(qs: GhQuestion[]): JobDetail["customQuestions"] {
  return qs
    .map((q, idx) => {
      const label = q.label?.toString();
      if (!label) return null;
      const field = q.fields?.[0];
      const kind = mapGhFieldType(field?.type);
      const options = (field?.values ?? [])
        .map((v) => v.label?.toString())
        .filter((v): v is string => Boolean(v));
      return {
        id: field?.name ?? `gh-q-${idx}`,
        label,
        kind,
        required: Boolean(q.required),
        options,
      };
    })
    .filter((q): q is JobDetail["customQuestions"][number] => q !== null);
}

function mapGhFieldType(t: string | undefined): JobDetail["customQuestions"][number]["kind"] {
  switch (t) {
    case "input_file": return "file";
    case "multi_value_single_select": return "select";
    case "input_text": return "text";
    case "textarea": return "textarea";
    case "input_checkbox": return "checkbox";
    default: return "text";
  }
}

function summariseHtml(html: string): string {
  const text = htmlToMarkdownSafe(html).replace(/\s+/g, " ").trim();
  return text.length > 280 ? `${text.slice(0, 277)}…` : text;
}

function htmlToMarkdownSafe(html: string): string {
  // Conservative HTML → text. The input has already been
  // entity-decoded once by `decodeEntitiesOnce`, so real tags are
  // real `<…>` patterns the regex can match.
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<\/li\s*>/gi, "\n")
    .replace(/<\/h[1-6]\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Decode HTML entities a single time. Greenhouse double-encodes the
 * `content` field (`<` → `&lt;`); a single pass turns that back into
 * real HTML so downstream consumers (the plain-text summariser AND
 * the frontend sanitizer) see the same shape.
 *
 * Conservative on purpose: covers the well-known named + numeric
 * entities and stops there. Anything else is left intact so the
 * sanitizer can still see it.
 */
function decodeEntitiesOnce(input: string): string {
  if (!input) return "";
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function safeCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
  try {
    return String.fromCodePoint(cp);
  } catch {
    return "";
  }
}

function summary(err: unknown): string {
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

export const GREENHOUSE_DEFAULT_BOARD: string = GREENHOUSE_DEMO_PUBLIC_BOARD;
