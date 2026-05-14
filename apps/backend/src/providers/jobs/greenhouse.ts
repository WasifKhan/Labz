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
import type {
  JobProvider,
  ProviderConfig,
  ProviderDetailResult,
  ProviderListResult,
} from "./types.js";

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

  async listJobs(limit: number): Promise<ProviderListResult> {
    if (this.cfg.mode === "fixture" || !this.cfg.liveBoardSlug) {
      return fixtureList(limit, "Fixture mode (no upstream call).");
    }
    const url =
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(this.cfg.liveBoardSlug)}/jobs`;
    try {
      const data = await fetchJson(url, this.cfg);
      const listings = toListings(data, this.cfg.liveBoardSlug).slice(0, limit);
      if (listings.length === 0) {
        return fixtureList(limit, "Live response had no jobs; using fixtures.");
      }
      return {
        listings,
        liveFetchUsed: true,
        fetchNote: `Live Greenhouse board "${this.cfg.liveBoardSlug}", ${listings.length} listings.`,
      };
    } catch (err) {
      return fixtureList(
        limit,
        `Live fetch failed (${summary(err)}). Using fixtures.`,
      );
    }
  }

  async getJob(externalId: string): Promise<ProviderDetailResult | null> {
    const fixture = GREENHOUSE_FIXTURE_DETAILS[externalId];
    if (this.cfg.mode === "fixture" || !this.cfg.liveBoardSlug) {
      if (!fixture) return null;
      return { detail: fixture, liveFetchUsed: false, fetchNote: "Fixture detail." };
    }
    const url =
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(this.cfg.liveBoardSlug)}` +
      `/jobs/${encodeURIComponent(externalId)}?questions=true`;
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
  return {
    ...listing,
    descriptionMarkdown: htmlToMarkdownSafe(j.content ?? ""),
    customQuestions: extractQuestions(j.questions ?? []),
    hasApplyUrl: Boolean(j.absolute_url),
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
  // Conservative HTML → text. We do NOT execute or trust upstream
  // markup; we only strip it to plain characters for safe rendering.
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
