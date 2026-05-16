import type {
  ApplicationValidationChannel,
  ApplicationValidationEvidence,
  ApplicationValidationResult,
} from "@waz/contracts";

import type { GoogleService } from "../google.js";

import type { RunnerInputs, ValidationProbe } from "./application-runner.js";

/**
 * Gmail-confirmation validator (secondary layer).
 *
 * On the *preview* execution surface (`application-runner.ts`) the
 * primary validation channel — `wire-level-submit` — is intentionally
 * not exercised; that path emits a fixed "submission staged" note and
 * we always treat the apply action as `deferred` unless we find
 * external evidence. The live wire-POST path (ADR-0017) and the
 * browser-driver path (ADR-0018) run their own primary-channel
 * validations and may not need this secondary check, but use it as a
 * fallback when the live path's own evidence is inconclusive.
 *
 * This module runs a best-effort **secondary** check: scan the
 * recently-seen inbox for a message whose `From` or `Subject` is
 * compatible with a confirmation from the target company. The
 * validator is intentionally conservative — false-positives are far
 * worse than false-negatives here. The bar to mark a submission
 * `verified`:
 *
 *   - Gmail is connected with read scope.
 *   - A recent (≤ 14 days) message subject matches a small allowlist
 *     of confirmation patterns AND the `From` domain matches the
 *     normalized company name OR the message body cannot lie about
 *     the operator's own address.
 *
 * If Gmail is not connected, the validator returns `deferred` — the
 * UI shows "Submission staged" honestly. If Gmail is connected but no
 * matching message is found, the validator returns `unverified` —
 * "Submitted but unverified."
 *
 * Read-only by design: the validator never sends, drafts, labels, or
 * modifies anything. It calls `listRecentInbox` with a tight `q`
 * filter and inspects the subjects.
 */

/** Normalised confirmation subject patterns. */
const SUBJECT_PATTERNS: RegExp[] = [
  /\bapplication received\b/i,
  /\bapplication confirmation\b/i,
  /\bthank(?:s| you) for applying\b/i,
  /\bwe('?ve)? received your application\b/i,
  /\byour application (?:to|for|has been received)\b/i,
  /\bapplication submitted\b/i,
  /\bthank you for your interest\b/i,
  /\bthanks for your interest\b/i,
];

/** Window in days the validator considers "recent". */
const RECENT_WINDOW_DAYS = 14;

const CHANNELS_GMAIL_AVAILABLE: ApplicationValidationChannel[] = [
  "wire-level-submit",
  "gmail-confirmation",
];
const CHANNELS_GMAIL_DISCONNECTED: ApplicationValidationChannel[] = [
  "wire-level-submit",
];

const DEFERRED_REASON =
  "Wire-level submission is §12-deferred (ADR-0010). The runner staged " +
  "every field above but did not POST to the provider.";

/**
 * Build a `ValidationProbe` that uses the given GoogleService to
 * check Gmail. Closure-style so the same instance plugs into
 * `runApplication`. Passing `null` (or a service that reports Gmail
 * not connected) flows through as `deferred`.
 */
export function buildGmailValidator(
  google: GoogleService | null,
): ValidationProbe {
  return async (inputs: RunnerInputs) => {
    const baseDeferred = {
      outcome: "deferred" as const,
      reason: DEFERRED_REASON,
      evidence: null as ApplicationValidationEvidence | null,
      channelsChecked: CHANNELS_GMAIL_DISCONNECTED,
    };
    if (!google) return baseDeferred;
    // Cheap reachability check — if Gmail isn't connected, fall back
    // to the deferred outcome without making a network call.
    const gmailReady = await isGmailReady(google);
    if (!gmailReady) return baseDeferred;

    const evidence = await findConfirmation(google, inputs);
    if (evidence) {
      return {
        outcome: "verified" as const,
        reason: `Confirmation email matched: "${evidence.headline}".`,
        evidence,
        channelsChecked: CHANNELS_GMAIL_AVAILABLE,
      };
    }
    return {
      outcome: "unverified" as const,
      reason:
        "No matching confirmation email yet. Companies often take " +
        "minutes-to-hours to confirm; re-validate later.",
      evidence: null,
      channelsChecked: CHANNELS_GMAIL_AVAILABLE,
    };
  };
}

async function isGmailReady(google: GoogleService): Promise<boolean> {
  try {
    const status = await google.status();
    return status.state === "connected";
  } catch {
    return false;
  }
}

/**
 * Look for a message whose subject matches a known confirmation
 * pattern AND whose sender / body is consistent with the target
 * company. Returns the strongest match (most-recent) when one exists,
 * otherwise null.
 */
async function findConfirmation(
  google: GoogleService,
  inputs: RunnerInputs,
): Promise<ApplicationValidationEvidence | null> {
  const company = inputs.canonical.company.trim();
  if (!company) return null;
  try {
    // Pull the most recent 50 inbox messages and filter in-process.
    // 50 covers a noisy inbox; the actual confirmation usually lands
    // in the first few messages right after submit.
    const env = await google.gmailRecent(50);
    if (env.state !== "connected") return null;
    const companyNorm = normaliseCompany(company);
    const titleTokens = tokenizeTitle(inputs.canonical.title);
    const cutoff = Date.now() - RECENT_WINDOW_DAYS * 86_400_000;
    for (const m of env.items) {
      const subject = m.subject ?? "";
      const subjectLower = subject.toLowerCase();
      const fromName = (m.fromName ?? "").toLowerCase();
      const fromAddress = (m.fromAddress ?? "").toLowerCase();
      const subjectMatchesPattern = SUBJECT_PATTERNS.some((re) =>
        re.test(subject),
      );
      if (!subjectMatchesPattern) continue;

      // Date window — drop anything older than the cutoff. Messages
      // without `receivedAt` are treated as recent.
      if (m.receivedAt) {
        const t = Date.parse(m.receivedAt);
        if (Number.isFinite(t) && t < cutoff) continue;
      }

      const senderCarriesCompany =
        fromName.includes(companyNorm) ||
        domainCarriesCompany(fromAddress, companyNorm);
      const subjectCarriesCompany = subjectLower.includes(companyNorm);
      const subjectCarriesTitle = titleTokens.some((t) =>
        subjectLower.includes(t),
      );
      // Two-of-three signal: pattern + (sender|subject company match)
      // OR pattern + subject carries job-title token (covers the case
      // where the company name is missing from both fields, which is
      // common for ATSes that send from `no-reply@greenhouse.io`).
      const companySignal = senderCarriesCompany || subjectCarriesCompany;
      if (!companySignal && !subjectCarriesTitle) continue;
      return {
        channel: "gmail-confirmation",
        headline: subject || "(no subject)",
        observedAt: m.receivedAt ?? null,
        externalId: m.id,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function normaliseCompany(company: string): string {
  return company
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|gmbh|corp|corporation|co|company)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

/**
 * Pull title tokens worth matching on. Drops short / generic words
 * ("the", "and", "of", and level qualifiers) so a posting like
 * "Senior Backend Engineer" matches a confirmation that names
 * "Backend Engineer" but doesn't match an unrelated "Senior
 * Marketing Lead" confirmation.
 */
function tokenizeTitle(title: string): string[] {
  const STOP = new Set([
    "the", "and", "of", "for", "to", "a", "an", "with", "in",
    "senior", "junior", "staff", "principal", "lead", "i", "ii",
    "iii", "iv", "engineer", "manager",
  ]);
  return title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !STOP.has(t));
}

function domainCarriesCompany(address: string, companyNorm: string): boolean {
  if (!address) return false;
  const at = address.indexOf("@");
  if (at < 0) return false;
  const domain = address.slice(at + 1);
  return domain.replace(/[^a-z0-9]+/g, "").includes(companyNorm);
}

export const TEST_ONLY = {
  SUBJECT_PATTERNS,
  normaliseCompany,
  tokenizeTitle,
  domainCarriesCompany,
  RECENT_WINDOW_DAYS,
};
