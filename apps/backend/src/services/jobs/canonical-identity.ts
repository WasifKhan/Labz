import { createHash } from "node:crypto";

import type { JobCompensation, JobListing } from "@waz/contracts";

/**
 * Pure canonical-identity helpers — no `DatabaseHandle`, no I/O, no
 * service state. These functions answer "given two sightings, are
 * they the same posting?" and shape the canonical hash used by
 * `CanonicalJobRepository`. They live outside the repository so the
 * repository contains only persistence concerns; the normalization
 * stack is just a string algebra over `JobListing` fields.
 *
 * Callers:
 *   - `canonical.ts` (`CanonicalJobRepository`) — uses every helper.
 *   - `dismiss-rules.ts` — uses `normalizeCompany` for the
 *     `match_value` normalization.
 *   - `application-attempts.ts` — historically called
 *     `normalizeCompany` during a post-query rollup; that rollup has
 *     moved into the service layer (see `jobs.ts`), but the helper
 *     remains shared.
 *
 * Identity strategy (see `deriveCanonicalHash` for the assembly):
 *
 *   1. ATS apply-URL fingerprint — when two listings share the same
 *      canonical apply URL stripped of tracking params, they are the
 *      same posting (handled at the repo layer when present).
 *   2. (normalized company, normalized title, bucketed location) —
 *      the cross-board content hash. The same role on Greenhouse and
 *      Lever collapses; "Remote · US" and "Remote, United States"
 *      collapse.
 *
 * We deliberately do NOT use the provider's external id in the
 * hash — that's per-board. The §2 audit guidance is explicit about
 * this.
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

export function normalizeText(input: string): string {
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

export function normalizeTitle(title: string): string {
  const tokens = normalizeText(title)
    .split(" ")
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));
  return tokens.join(" ");
}

export function bucketLocation(location: string): {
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

export function canonicalApplyUrl(url: string): string | null {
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

export function compensationFromSummary(summary: string): JobCompensation | null {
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
