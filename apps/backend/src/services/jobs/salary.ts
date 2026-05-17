import type { CanonicalJob, JobCompensation } from "@waz/contracts";

import { COMPENSATION_TARGET_CAD, CURRENCY_TO_CAD } from "./profile.js";

/**
 * Salary normalisation + compensation-fit classification.
 *
 * The job-board providers expose comp in wildly inconsistent shapes:
 * structured ranges on Lever, regex-extracted ranges on Greenhouse
 * metadata, ad-hoc strings in free-form summaries on Ashby. The
 * canonical store already promotes structured fields onto
 * `CanonicalJob.compensation` and falls back to a summary regex.
 * This module is the one place that turns that mess into a single
 * comparable number (the upper-end of the range, normalized to CAD
 * per year) and a discrete tier the ranking engine and the UI both
 * understand.
 *
 * The buckets follow the spec from the user's brief:
 *
 *   confirmed_above_target       — structured range whose CAD upper
 *                                  bound clearly clears the target.
 *   likely_above_target          — structured range or single value
 *                                  whose CAD upper bound clears the
 *                                  target after best-effort FX, but
 *                                  the currency or upper bound is
 *                                  ambiguous.
 *   unknown_salary_but_plausible — no comp listed AND the role looks
 *                                  senior enough that the band is
 *                                  plausibly above target (decided by
 *                                  the ranking engine, not here).
 *                                  This module reports `unknown_salary`
 *                                  and lets the caller upgrade.
 *   below_target                 — clearly below the threshold.
 *   clearly_too_low              — far below (e.g. < 50% of target).
 */

export type CompensationFit =
  | "confirmed_above_target"
  | "likely_above_target"
  | "unknown_salary_but_plausible"
  | "unknown_salary"
  | "below_target"
  | "clearly_too_low";

export type CompensationConfidence =
  | "explicit_high"
  | "explicit_low"
  | "unknown_but_likely_high"
  | "unknown_and_unclear"
  | "reject_low";

export interface NormalizedCompensation {
  /** Best-effort upper bound in CAD/year; null when not parseable. */
  cadUpperPerYear: number | null;
  /** Best-effort midpoint in CAD/year; null when not parseable. */
  cadMidpointPerYear: number | null;
  /** Currency reported on the source (uppercase) or null. */
  sourceCurrency: string | null;
  /** Period reported on the source. */
  sourcePeriod: JobCompensation["period"];
  /** Discrete bucket the UI + ranking engine can render. */
  fit: CompensationFit;
  /** Explainable confidence class for filtering and display. */
  confidence: CompensationConfidence;
  /** Short single-sentence reason the operator sees in the UI. */
  reasoning: string;
}

/**
 * Public entry-point. Pure of side-effects. The caller passes a
 * canonical job and (optionally) hints about whether the role looks
 * senior enough to promote `unknown_salary` to
 * `unknown_salary_but_plausible`; we keep that promotion outside this
 * module so the salary logic stays single-purpose.
 */
export function classifyCompensation(
  job: CanonicalJob,
  opts: { targetCad?: number } = {},
): NormalizedCompensation {
  const target = opts.targetCad ?? COMPENSATION_TARGET_CAD;
  const comp = job.compensation;
  if (!comp) {
    return {
      cadUpperPerYear: null,
      cadMidpointPerYear: null,
      sourceCurrency: null,
      sourcePeriod: "unknown",
      fit: "unknown_salary",
      confidence: "unknown_and_unclear",
      reasoning: "No salary listed; senior roles may still meet the CAD 220K floor when the role is clearly senior and technical.",
    };
  }

  const sourceCurrency = (comp.currency ?? null)?.toUpperCase() ?? null;
  const periodMultiplier = annualMultiplier(comp.period);
  const upper = pickUpper(comp);
  const lower = pickLower(comp);
  const midpoint = pickMidpoint(comp);

  if (upper === null && lower === null) {
    return {
      cadUpperPerYear: null,
      cadMidpointPerYear: null,
      sourceCurrency,
      sourcePeriod: comp.period,
      fit: "unknown_salary",
      confidence: "unknown_and_unclear",
      reasoning: `Compensation field present but unparseable ("${comp.display}").`,
    };
  }

  const fxRate = sourceCurrency ? (CURRENCY_TO_CAD[sourceCurrency] ?? 1.0) : 1.0;
  const cadUpper = upper !== null ? upper * periodMultiplier * fxRate : null;
  const cadMidpoint = midpoint !== null ? midpoint * periodMultiplier * fxRate : null;

  // Choose the comparison anchor: upper bound is what a senior IC
  // usually negotiates toward, but if we only have a lower bound, use
  // that and surface the missing upper bound in the reasoning.
  const anchor = cadUpper ?? (lower !== null ? lower * periodMultiplier * fxRate : null);

  // Reasoning components — assembled at the bottom into one string.
  const fxNote =
    sourceCurrency && sourceCurrency !== "CAD"
      ? ` (${sourceCurrency}→CAD @ ${fxRate.toFixed(2)})`
      : "";

  if (anchor === null) {
    return {
      cadUpperPerYear: null,
      cadMidpointPerYear: null,
      sourceCurrency,
      sourcePeriod: comp.period,
      fit: "unknown_salary",
      confidence: "unknown_and_unclear",
      reasoning: `Compensation field present but unparseable ("${comp.display}").`,
    };
  }

  const ratio = anchor / target;

  if (ratio < 0.5) {
    return {
      cadUpperPerYear: cadUpper,
      cadMidpointPerYear: cadMidpoint,
      sourceCurrency,
      sourcePeriod: comp.period,
      fit: "clearly_too_low",
      confidence: "reject_low",
      reasoning: `Top of range ≈ CAD ${formatCad(anchor)}${fxNote}, far below the CAD ${formatCad(target)} target.`,
    };
  }
  if (ratio < 0.85) {
    return {
      cadUpperPerYear: cadUpper,
      cadMidpointPerYear: cadMidpoint,
      sourceCurrency,
      sourcePeriod: comp.period,
      fit: "below_target",
      confidence: "explicit_low",
      reasoning: `Top of range ≈ CAD ${formatCad(anchor)}${fxNote}, below the CAD ${formatCad(target)} target.`,
    };
  }
  if (ratio >= 1.1) {
    return {
      cadUpperPerYear: cadUpper,
      cadMidpointPerYear: cadMidpoint,
      sourceCurrency,
      sourcePeriod: comp.period,
      fit: "confirmed_above_target",
      confidence: "explicit_high",
      reasoning: `Top of range ≈ CAD ${formatCad(anchor)}${fxNote}, comfortably above the CAD ${formatCad(target)} target.`,
    };
  }
  return {
    cadUpperPerYear: cadUpper,
    cadMidpointPerYear: cadMidpoint,
    sourceCurrency,
    sourcePeriod: comp.period,
    fit: "likely_above_target",
    confidence: "explicit_high",
    reasoning: `Top of range ≈ CAD ${formatCad(anchor)}${fxNote}, near or above the CAD ${formatCad(target)} target.`,
  };
}

/**
 * Annualisation multiplier. We assume 2080 working hours / year and
 * 12 months for completeness. `unknown` defaults to 1.0 — the period
 * is reported in the source and most public job-board feeds use
 * yearly comp.
 */
function annualMultiplier(period: JobCompensation["period"]): number {
  switch (period) {
    case "year":
      return 1;
    case "month":
      return 12;
    case "hour":
      return 2080;
    case "unknown":
    default:
      return 1;
  }
}

function pickUpper(comp: JobCompensation): number | null {
  if (typeof comp.max === "number" && Number.isFinite(comp.max) && comp.max > 0) {
    return comp.max;
  }
  if (typeof comp.min === "number" && Number.isFinite(comp.min) && comp.min > 0) {
    return comp.min;
  }
  return null;
}

function pickLower(comp: JobCompensation): number | null {
  if (typeof comp.min === "number" && Number.isFinite(comp.min) && comp.min > 0) {
    return comp.min;
  }
  return null;
}

function pickMidpoint(comp: JobCompensation): number | null {
  if (
    typeof comp.min === "number" && Number.isFinite(comp.min) && comp.min > 0 &&
    typeof comp.max === "number" && Number.isFinite(comp.max) && comp.max > 0
  ) {
    return (comp.min + comp.max) / 2;
  }
  return pickUpper(comp);
}

function formatCad(amount: number): string {
  if (amount >= 1_000_000) return `${(amount / 1_000_000).toFixed(2)}M`;
  if (amount >= 1_000) return `${Math.round(amount / 1_000)}K`;
  return `${Math.round(amount)}`;
}

export const TEST_ONLY = {
  annualMultiplier,
  pickUpper,
  pickLower,
  pickMidpoint,
  formatCad,
};
