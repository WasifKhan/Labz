import type { CanonicalJob } from "@waz/contracts";

import { WASIF_PROFILE } from "./profile.js";

/**
 * Location classification.
 *
 * Rules from the brief:
 *   - On-site or hybrid: GTA/Toronto only.
 *   - Remote: anywhere; prefer Canada/USA.
 *   - Reject hybrid/on-site outside the GTA.
 *
 * The classifier is forgiving with ambiguous strings — a `null`-ish
 * location is `location_unclear`, not a reject. Strings like "Hybrid
 * Toronto" pass; "Hybrid New York" does not. "Remote · Worldwide"
 * passes as `remote_acceptable`; "Remote · Canada" or "Remote · US"
 * upgrade to `remote_preferred`.
 */

export type LocationFit =
  | "remote_preferred"
  | "remote_acceptable"
  | "gta_hybrid_or_onsite"
  | "location_unclear"
  | "non_gta_onsite_reject";

export type LocationCategory =
  | "gta_commutable"
  | "canada_remote"
  | "usa_remote"
  | "north_america_remote"
  | "global_remote"
  | "restricted_remote"
  | "invalid_location";

export interface LocationVerdict {
  fit: LocationFit;
  category: LocationCategory;
  /** True iff the listing has a remote signal at all. */
  isRemote: boolean;
  /** True iff the role is in the GTA (remote-from-GTA also counts). */
  inGta: boolean;
  /** Short single-sentence reason the operator sees in the UI. */
  reasoning: string;
}

/**
 * The CanonicalJob already carries a `remote: boolean` flag computed
 * by `bucketLocation` in canonical.ts. We use it as a hint but never
 * trust it on its own — the free-form `location` string is the source
 * of truth here because some boards lump "Hybrid – Boston" into the
 * remote bucket.
 */
export function classifyLocation(job: CanonicalJob): LocationVerdict {
  const raw = (job.location ?? "").trim();
  if (raw.length === 0 || raw === "—") {
    return {
      fit: "location_unclear",
      category: "invalid_location",
      isRemote: Boolean(job.remote),
      inGta: false,
      reasoning: "Location not specified by the provider.",
    };
  }
  const lc = raw.toLowerCase();

  const hasGta = WASIF_PROFILE.gtaCities.some((c) => lc.includes(c));
  const remoteSignal = /\b(remote|distributed|anywhere|work\s+from\s+home|wfh)\b/.test(lc);
  const hybridSignal = /\bhybrid\b/.test(lc);
  const onsiteSignal = /\b(on[- ]?site|in[- ]?office|in[- ]?person)\b/.test(lc);
  const naSignal = WASIF_PROFILE.northAmericaTokens.some((t) => lc.includes(t));
  const canadaSignal = /\b(canada|canadian|ontario|toronto|gta|greater toronto)\b/.test(lc);
  const usaSignal = /\b(usa|united states|u\.s\.|u\.s|us only|us-only|america|american)\b/.test(lc);
  const incompatibleRemoteRestriction =
    remoteSignal &&
    /\b(uk|united kingdom|europe|european union|eu only|emea|germany|france|netherlands|india|singapore|australia|new zealand|latam|brazil|mexico only)\b/.test(lc) &&
    !canadaSignal &&
    !usaSignal &&
    !naSignal;

  // Remote-with-anchor: "Remote, must be located near our NYC office"
  // — we should reject when the anchor is outside the GTA.
  const remoteButNearOffice =
    remoteSignal && /\b(near|located in|based in|must be in)\b/.test(lc);

  if (remoteSignal && incompatibleRemoteRestriction) {
    return {
      fit: "non_gta_onsite_reject",
      category: "restricted_remote",
      isRemote: true,
      inGta: false,
      reasoning: `Remote role is restricted outside Canada/USA/North America (${raw}) — rejected.`,
    };
  }

  if (remoteSignal && !hybridSignal && !remoteButNearOffice) {
    // Pure remote (or remote-with-region-hint that includes Canada/USA).
    if (hasGta || canadaSignal) {
      return {
        fit: "remote_preferred",
        category: hasGta ? "gta_commutable" : "canada_remote",
        isRemote: true,
        inGta: hasGta,
        reasoning: `Remote in ${hasGta ? "the GTA" : "Canada"} — top preference.`,
      };
    }
    if (usaSignal) {
      return {
        fit: "remote_preferred",
        category: "usa_remote",
        isRemote: true,
        inGta: false,
        reasoning: `Remote in the USA (${raw}) — strong fit.`,
      };
    }
    if (naSignal) {
      return {
        fit: "remote_preferred",
        category: "north_america_remote",
        isRemote: true,
        inGta: false,
        reasoning: `Remote in North America (${raw}) — strong fit.`,
      };
    }
    return {
      fit: "remote_acceptable",
      category: "global_remote",
      isRemote: true,
      inGta: false,
      reasoning: `Remote (${raw}) — acceptable; Canada/USA-only preferred.`,
    };
  }

  if (hybridSignal || onsiteSignal) {
    if (hasGta) {
      return {
        fit: "gta_hybrid_or_onsite",
        category: "gta_commutable",
        isRemote: false,
        inGta: true,
        reasoning: `${hybridSignal ? "Hybrid" : "On-site"} in the GTA — acceptable.`,
      };
    }
    return {
      fit: "non_gta_onsite_reject",
      category: "invalid_location",
      isRemote: false,
      inGta: false,
      reasoning: `${hybridSignal ? "Hybrid" : "On-site"} outside the GTA (${raw}) — rejected.`,
    };
  }

  if (remoteButNearOffice) {
    if (hasGta) {
      return {
        fit: "gta_hybrid_or_onsite",
        category: "gta_commutable",
        isRemote: true,
        inGta: true,
        reasoning: `Remote but anchored to a GTA office — acceptable.`,
      };
    }
    return {
      fit: "non_gta_onsite_reject",
      category: "restricted_remote",
      isRemote: true,
      inGta: false,
      reasoning: `Remote but anchored to a non-GTA office (${raw}) — rejected.`,
    };
  }

  // A bare city string. If it's a GTA city, classify as on-site GTA;
  // otherwise treat as non-GTA on-site reject UNLESS the canonical
  // `remote` flag is true (a board may have set it implicitly).
  if (hasGta) {
    return {
      fit: "gta_hybrid_or_onsite",
      category: "gta_commutable",
      isRemote: false,
      inGta: true,
      reasoning: `Listed in the GTA (${raw}).`,
    };
  }
  if (job.remote) {
    return {
      fit: "remote_acceptable",
      category: "global_remote",
      isRemote: true,
      inGta: false,
      reasoning: `Provider marked remote (${raw}).`,
    };
  }
  return {
    fit: "non_gta_onsite_reject",
    category: "invalid_location",
    isRemote: false,
    inGta: false,
    reasoning: `On-site outside the GTA (${raw}) — rejected.`,
  };
}
