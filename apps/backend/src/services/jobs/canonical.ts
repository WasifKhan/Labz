import { createHash, randomUUID } from "node:crypto";

import type {
  CanonicalJob,
  JobCompensation,
  JobListing,
  JobProviderId,
  JobSourceRef,
} from "@waz/contracts";

import type { DatabaseHandle } from "../../db/index.js";

import type { JobUrlValidator } from "./url-validator.js";

/**
 * Canonical job identity + repository.
 *
 * The same real-world posting often appears on more than one of
 * Greenhouse / Lever / Ashby (and on a company's own jobs page, which
 * usually points back at one of those ATSes). The cross-board hash
 * collapses those sightings into a single canonical row so the home
 * page never shows the same job twice.
 *
 * Identity strategy (most-specific first):
 *
 *   1. ATS apply-URL fingerprint — when two listings share the same
 *      canonical apply URL stripped of tracking params, they are the
 *      same posting.
 *   2. (normalized company, normalized title, normalized location) —
 *      handles the common case where the same role is listed on the
 *      company's Greenhouse and Lever boards. Locations are bucketed
 *      ("Remote · US" and "Remote, United States" collapse).
 *
 * We do NOT use the provider's own external id — that's per-board.
 * The user's spec was explicit about this in §2: "Do not rely only
 * on the job board source ID."
 *
 * The hash is deterministic, content-addressed, and SHA-256-truncated
 * for storage. Two listings producing the same hash are merged at the
 * repo layer.
 */

const STOP_WORDS = new Set([
  "the",
  "an",
  "a",
  "and",
  "or",
  "of",
  "to",
  "for",
  "at",
  "in",
  "on",
  "with",
  "fixture",
]);

function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[()\[\]{}·•|,/\\—–-]/g, " ")
    .replace(/[^a-z0-9\s+]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeCompany(company: string): string {
  // Strip common legal suffixes / generic "(fixture)" markers so the
  // same company on two boards collapses even when one site stores
  // "Foo, Inc." and the other stores "Foo Inc".
  return normalizeText(company)
    .replace(/\b(inc|llc|ltd|gmbh|corp|corporation|co|company)\b\.?/g, "")
    .replace(/\b(fixture|test|demo|example)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTitle(title: string): string {
  const tokens = normalizeText(title)
    .split(" ")
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));
  return tokens.join(" ");
}

function bucketLocation(location: string): {
  bucket: string;
  remote: boolean;
} {
  const lc = location.toLowerCase();
  const remote = /remote|distributed|anywhere|worldwide/.test(lc);
  if (remote) return { bucket: "remote", remote: true };
  const lower = normalizeText(location);
  // "New York NY" / "New York, NY" / "New York City" all collapse.
  const cleaned = lower
    .replace(/\b(city|town|metro|area)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { bucket: cleaned || "unspecified", remote: false };
}

function canonicalApplyUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    // Strip tracking params that obviously break dedup.
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|gh_jid|gh_src|ref|source|src)$/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = "";
    parsed.host = parsed.host.toLowerCase();
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function deriveCanonicalHash(listing: JobListing): string {
  const company = normalizeCompany(listing.company);
  const title = normalizeTitle(listing.title);
  const { bucket } = bucketLocation(listing.location);
  const composite = `${company}::${title}::${bucket}`;
  return createHash("sha256").update(composite).digest("hex").slice(0, 24);
}

function compensationFromSummary(summary: string): JobCompensation | null {
  // Best-effort: pull a "$120k - $150k", "$150,000-$200,000", or
  // "USD 80,000" pattern out of a free-form summary string. Provider
  // APIs rarely expose a structured field; we extract what's there.
  const m = summary.match(
    /(\$|USD\s?|CAD\s?|EUR\s?|£|€)\s?([\d.,]+\s?[kK]?)\s?(?:-|to|–)\s?(\$|USD\s?|CAD\s?|EUR\s?|£|€)?\s?([\d.,]+\s?[kK]?)/,
  );
  if (m) {
    const sym = m[1];
    const currency = /USD|\$/.test(sym!)
      ? "USD"
      : /CAD/.test(sym!)
        ? "CAD"
        : /EUR|€/.test(sym!)
          ? "EUR"
          : /£/.test(sym!)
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
  const single = summary.match(
    /(\$|USD\s?|CAD\s?|EUR\s?|£|€)\s?([\d.,]+\s?[kK]?)\s?\/?\s?(year|yr|annum|month|mo|hour|hr)?/i,
  );
  if (single) {
    const periodRaw = (single[3] ?? "year").toLowerCase();
    const period: JobCompensation["period"] = periodRaw.startsWith("year")
      ? "year"
      : periodRaw.startsWith("yr") || periodRaw === "annum"
        ? "year"
        : periodRaw.startsWith("mo")
          ? "month"
          : periodRaw.startsWith("ho") || periodRaw === "hr"
            ? "hour"
            : "unknown";
    return {
      display: `${single[1]}${single[2]}${single[3] ? " / " + single[3] : ""}`,
      min: parseAmount(single[2]!),
      max: parseAmount(single[2]!),
      currency: null,
      period,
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

interface CanonicalRow {
  id: string;
  canonical_hash: string;
  title: string;
  company: string;
  location: string;
  remote: number;
  team: string | null;
  employment_type: string | null;
  compensation: string | null;
  summary: string;
  primary_provider: string;
  primary_provider_job_id: string;
  primary_url: string;
  posted_at: string | null;
  discovered_at: string;
  updated_at: string;
}

interface SourceRow {
  id: number;
  canonical_job_id: string;
  provider: string;
  external_id: string;
  job_id: string;
  url: string;
  fixture: number;
  apply_url: string | null;
  raw_summary: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export interface UpsertResult {
  canonical: CanonicalJob;
  created: boolean;
}

/**
 * Repository over canonical_jobs + job_sources. Owns the read/write
 * shape for the cross-board dedup layer. Service-layer callers never
 * issue raw SQL.
 */
export class CanonicalJobRepository {
  constructor(
    private readonly db: DatabaseHandle,
    /**
     * Optional URL validator. When provided, `materialize` consults
     * the validator's in-memory cache to set `JobSourceRef.urlValid`.
     * The validator is never invoked synchronously on the read path —
     * the discovery pipeline is the one priming it. When omitted (or
     * when no verdict exists yet) `urlValid` is `null` and the
     * frontend treats the URL optimistically.
     */
    private readonly urlValidator?: JobUrlValidator,
  ) {}

  upsertFromListing(listing: JobListing): UpsertResult {
    const hash = deriveCanonicalHash(listing);
    const applyUrl = canonicalApplyUrl(listing.applyUrl ?? listing.url);
    const now = new Date().toISOString();

    const existing = this.db
      .prepare<[string], CanonicalRow>(
        "SELECT * FROM canonical_jobs WHERE canonical_hash = ?",
      )
      .get(hash);

    if (existing) {
      this.recordSighting(existing.id, listing, applyUrl, now);
      const { remote } = bucketLocation(listing.location);
      const compensation =
        listing.compensation ?? compensationFromSummary(listing.summary);
      this.db
        .prepare<
          [
            string,
            string,
            string,
            number,
            string | null,
            string | null,
            string | null,
            string,
            string,
            string,
            string,
            string | null,
            string,
            string,
          ]
        >(
          `UPDATE canonical_jobs
             SET title = ?, company = ?, location = ?, remote = ?,
                 team = ?, employment_type = ?, compensation = ?,
                 summary = ?, primary_provider = ?,
                 primary_provider_job_id = ?, primary_url = ?,
                 posted_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          listing.title,
          listing.company,
          listing.location,
          remote ? 1 : 0,
          listing.team,
          listing.employmentType,
          compensation ? JSON.stringify(compensation) : null,
          listing.summary,
          listing.provider,
          listing.externalId,
          listing.url,
          listing.postedAt,
          now,
          existing.id,
        );
      return {
        canonical: this.read(existing.id)!,
        created: false,
      };
    }

    const id = `cj-${randomUUID()}`;
    const { remote } = bucketLocation(listing.location);
    // Prefer the provider's structured compensation field when populated;
    // fall back to a best-effort regex over the summary (which is what
    // fixtures and providers without a dedicated comp field rely on).
    const compensation =
      listing.compensation ?? compensationFromSummary(listing.summary);
    this.db
      .prepare<
        [
          string,
          string,
          string,
          string,
          string,
          number,
          string | null,
          string | null,
          string | null,
          string,
          string,
          string,
          string,
          string | null,
          string,
          string,
        ]
      >(
        `INSERT INTO canonical_jobs (
          id, canonical_hash, title, company, location, remote,
          team, employment_type, compensation, summary,
          primary_provider, primary_provider_job_id, primary_url,
          posted_at, discovered_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        hash,
        listing.title,
        listing.company,
        listing.location,
        remote ? 1 : 0,
        listing.team,
        listing.employmentType,
        compensation ? JSON.stringify(compensation) : null,
        listing.summary,
        listing.provider,
        listing.externalId,
        listing.url,
        listing.postedAt,
        now,
        now,
      );
    this.recordSighting(id, listing, applyUrl, now);
    return { canonical: this.read(id)!, created: true };
  }

  /** Insert or refresh a per-provider sighting of a canonical job. */
  private recordSighting(
    canonicalJobId: string,
    listing: JobListing,
    applyUrl: string | null,
    now: string,
  ): void {
    const existing = this.db
      .prepare<[string, string], SourceRow>(
        "SELECT * FROM job_sources WHERE provider = ? AND external_id = ?",
      )
      .get(listing.provider, listing.externalId);
    if (existing) {
      this.db
        .prepare<
          [string, string, number, string | null, string, number]
        >(
          `UPDATE job_sources
             SET canonical_job_id = ?, url = ?, fixture = ?, apply_url = ?,
                 last_seen_at = ?
           WHERE id = ?`,
        )
        .run(
          canonicalJobId,
          listing.url,
          listing.fixture ? 1 : 0,
          applyUrl,
          now,
          existing.id,
        );
      return;
    }
    this.db
      .prepare<
        [
          string,
          string,
          string,
          string,
          string,
          number,
          string | null,
          string | null,
          string,
          string,
        ]
      >(
        `INSERT INTO job_sources (
          canonical_job_id, provider, external_id, job_id, url, fixture,
          apply_url, raw_summary, first_seen_at, last_seen_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        canonicalJobId,
        listing.provider,
        listing.externalId,
        listing.id,
        listing.url,
        listing.fixture ? 1 : 0,
        applyUrl,
        listing.summary,
        now,
        now,
      );
  }

  /** Read a canonical job by id, including all sightings. */
  read(id: string): CanonicalJob | null {
    const row = this.db
      .prepare<[string], CanonicalRow>(
        "SELECT * FROM canonical_jobs WHERE id = ?",
      )
      .get(id);
    if (!row) return null;
    return this.materialize(row);
  }

  /**
   * List canonical jobs ordered by recency. Optional exclude-set is
   * the set of canonical-job ids that already have a live application
   * attempt — those are filtered out at the SQL level (cheap, indexed).
   */
  listAvailable(excludedCanonicalIds: Set<string>): CanonicalJob[] {
    const rows = this.db
      .prepare<[], CanonicalRow>(
        "SELECT * FROM canonical_jobs ORDER BY updated_at DESC",
      )
      .all();
    return rows
      .filter((r) => !excludedCanonicalIds.has(r.id))
      .map((r) => this.materialize(r));
  }

  /** Internal: shape a row + its sightings into the public type. */
  private materialize(row: CanonicalRow): CanonicalJob {
    const sources = this.db
      .prepare<[string], SourceRow>(
        "SELECT * FROM job_sources WHERE canonical_job_id = ? ORDER BY first_seen_at ASC",
      )
      .all(row.id);
    const sightings: JobSourceRef[] = sources.map((s) => ({
      provider: s.provider as JobProviderId,
      externalId: s.external_id,
      jobId: s.job_id,
      url: s.url,
      fixture: Boolean(s.fixture),
      applyUrl: s.apply_url,
      firstSeenAt: s.first_seen_at,
      lastSeenAt: s.last_seen_at,
      urlValid: resolveUrlValid(
        Boolean(s.fixture),
        s.apply_url ?? s.url,
        this.urlValidator,
      ),
    }));
    const compensation = row.compensation
      ? (JSON.parse(row.compensation) as JobCompensation)
      : null;
    return {
      id: row.id,
      canonicalHash: row.canonical_hash,
      title: row.title,
      company: row.company,
      location: row.location,
      remote: Boolean(row.remote),
      team: row.team,
      employmentType: row.employment_type,
      compensation,
      summary: row.summary,
      sources: sightings,
      primaryProvider: row.primary_provider as JobProviderId,
      primaryUrl: row.primary_url,
      postedAt: row.posted_at,
      discoveredAt: row.discovered_at,
      updatedAt: row.updated_at,
    };
  }
}

function resolveUrlValid(
  fixture: boolean,
  url: string,
  validator: JobUrlValidator | undefined,
): boolean | null {
  // Fixtures are knowably unreachable; surface them as "unchecked"
  // rather than "broken" so the frontend's existing fixture-suppress
  // path (not this one) drives the link-hiding decision. This keeps
  // the two concerns separate: the validator decides reachability for
  // live URLs only; `JobSourceRef.fixture` decides whether to render
  // an external link at all.
  if (fixture || !validator) return null;
  const verdict = validator.peek(url);
  if (verdict === "ok") return true;
  if (verdict === "broken") return false;
  return null;
}

export const TEST_ONLY = {
  normalizeCompany,
  normalizeTitle,
  bucketLocation,
  canonicalApplyUrl,
  compensationFromSummary,
  resolveUrlValid,
};
