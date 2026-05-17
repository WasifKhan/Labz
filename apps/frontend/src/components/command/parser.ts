import type { FocusKind, FocusSelection, FocusState } from "../focus/types";

import type { ActiveContextDescriptor } from "./context";
import { isModifiable } from "./context";

/**
 * Command-first input parser (ADR-0015).
 *
 * Waz is single-user software, not a generic NLU surface. The parser
 * is a small, deterministic, testable classifier — no LLM.
 *
 * Intents (in priority order — first match wins):
 *
 *   - `clear`            — short navigation phrases like "back", "home".
 *   - `open`             — "open the second one", "show my jobs".
 *   - `action`           — explicit verb on the focused item: send /
 *                          apply / cancel / draft. Only when a handler
 *                          is registered for that action.
 *   - `save_preference`  — phrase patterns that extract a structured
 *                          preference (e.g. "save / remember that I
 *                          [only|never|always] …"). May co-fire with
 *                          `modify_active` (the same utterance often
 *                          wants both: "say I'm only interested above
 *                          250K CAD" → modify the draft AND save the
 *                          preference).
 *   - `modify_active`    — natural-language instruction with the active
 *                          context's `onModify` channel. Fires when the
 *                          input doesn't match any explicit verb and
 *                          the active context is modifiable.
 *   - `chat`             — fallback; sent to /api/chat as a question.
 *   - `noop`             — empty input.
 *
 * Routing for the new intents is implemented in
 * `WazHeader.dispatch()`. The active-context registration lives in
 * `command/context.tsx`.
 */
export type CommandIntent =
  | { kind: "action"; action: "draft" | "send" | "apply" | "cancel" }
  | { kind: "open"; focusKind: FocusKind; query: string }
  | { kind: "clear" }
  | {
      kind: "modify_active";
      /** Raw input, passed verbatim to `onModify`. */
      hint: string;
    }
  | {
      kind: "save_preference";
      /** Structured preference extracted from the phrase. */
      preference: PreferenceSpec;
      /**
       * Whether the same utterance should also trigger a draft
       * modification. Set when the trigger phrase carries content
       * beyond the bare preference (e.g. "say I'm only interested
       * above 250K CAD" — the model also has to apply it to the
       * visible draft).
       */
      alsoModifyActive: boolean;
      /** Raw input; useful for both the modify call and the audit toast. */
      hint: string;
    }
  | { kind: "chat"; text: string }
  | { kind: "noop" };

/**
 * Minimal structured preference. The parser only emits this when it
 * can pull a confident `(key, value, note)` from a recognised phrase.
 */
export interface PreferenceSpec {
  key: string;
  value: unknown;
  /** Human-readable note shown back to the operator (and stored). */
  note: string;
}

/**
 * Verb prefixes for the explicit-action intents. Each fires only when
 * the utterance *starts* with the verb AND is at most
 * `ACTION_MAX_WORDS` words. A longer sentence that happens to begin
 * with one of these verbs goes to the natural-language path so
 * "reply that I am not available" or "send it to John about pricing"
 * doesn't accidentally trigger a real send.
 *
 * Order matters: cancel runs first so "discard draft" → cancel rather
 * than draft; send runs before draft so "send the draft" → send.
 */
const ACTION_VERBS: Array<{
  re: RegExp;
  action: "draft" | "send" | "apply" | "cancel";
}> = [
  { re: /^(cancel|discard|abort|close|nevermind)\b/i, action: "cancel" },
  { re: /^(send|deliver)\b/i, action: "send" },
  { re: /^(draft|write|prepare|reply|respond|compose)\b/i, action: "draft" },
  { re: /^(apply|submit)\b/i, action: "apply" },
];

const ACTION_MAX_WORDS = 5;

const KIND_KEYWORDS: Array<{ re: RegExp; focusKind: FocusKind }> = [
  { re: /\b(emails?|inbox|messages?|mail)\b/i, focusKind: "gmail-message" },
  {
    re: /\b(calendar( event)?|events?|meetings?|appointments?)\b/i,
    focusKind: "calendar-event",
  },
  { re: /\b(drive( file)?|files?|documents?|docs?)\b/i, focusKind: "drive-file" },
  { re: /\b(jobs?|postings?|roles?|positions?)\b/i, focusKind: "job" },
  {
    re: /\b(accounts?|transactions?|finance|banking?|purchases?)\b/i,
    focusKind: "bank-account",
  },
  { re: /\b(approvals?|pending)\b/i, focusKind: "approval" },
];

const OPEN_RE = /^(open|show|find|view|pull up)\b\s*(.*)$/i;
const CLEAR_RE = /^(back|back to waz|home|clear|done|dismiss|nevermind)\b/i;

/**
 * Preference-extraction templates. Each handler returns `null` to
 * decline. The first non-null match wins. Adding a template is a
 * single-file change.
 *
 * Each template carries `alsoModifyActive` semantics: true when the
 * same utterance is naturally also a draft-modification ("say I'm
 * only interested above $X" should both save the floor and update
 * the visible draft).
 */
type PreferenceTemplate = {
  /** Quick screen so we don't run every regex on every keystroke. */
  guard: RegExp;
  /** Try to extract a PreferenceSpec; return null to decline. */
  extract: (text: string) => {
    spec: PreferenceSpec;
    alsoModifyActive: boolean;
  } | null;
};

// "remember / save / from now on / make a note that …"
const SAVE_PHRASE = /\b(remember|save|note|from now on|always|make a note( that)?)\b/i;

const COMP_FLOOR_RE =
  /(?:^|\b)(?:i('?m| am)?\s+)?(?:only\s+)?(?:interested|looking|open|considering|want|seeking|seek|hiring|interview(?:s|ing)?)?\s*(?:in\s+)?(?:roles?|jobs?|opportunit(?:y|ies)|positions?)?\s*(?:that(?:'?s| is| are)?\s+|paying|that\s+pay|at|above|over|>=?|>|of\s+at\s+least|at\s+least|>=|≥)\s*\$?\s*([0-9](?:[0-9,]{0,9}))\s*(k|thousand|m|mm|million)?\s*(cad|usd|gbp|eur|cad\.|usd\.)?\b/i;

const PREFERENCE_TEMPLATES: PreferenceTemplate[] = [
  // Compensation floor: "above 250K CAD", "at least $200,000 USD",
  // "only interested above 250k CAD", "remember that I want >250K cad".
  {
    guard: /\b[0-9][0-9,]{1,9}\s*(k|thousand|m|mm|million)?\b/i,
    extract(text) {
      const m = COMP_FLOOR_RE.exec(text);
      if (!m) return null;
      const rawNumber = Number((m[2] ?? "").replace(/,/g, ""));
      if (!Number.isFinite(rawNumber) || rawNumber <= 0) return null;
      const magnitude = (m[3] ?? "").toLowerCase();
      let amount = rawNumber;
      if (magnitude === "k" || magnitude === "thousand") amount *= 1_000;
      else if (magnitude === "m" || magnitude === "mm" || magnitude === "million") {
        amount *= 1_000_000;
      } else if (rawNumber < 1_000) {
        // "above 250" with no magnitude is ambiguous; default to K
        // because that's what Wasif's domain (job offers) implies.
        amount *= 1_000;
      }
      const currencyToken = (m[4] ?? "").toLowerCase().replace(/\./g, "");
      const currency =
        currencyToken === "usd"
          ? "USD"
          : currencyToken === "gbp"
            ? "GBP"
            : currencyToken === "eur"
              ? "EUR"
              : "CAD"; // local default; Wasif is in Canada (root §1 / ADR-0007).
      // Sanity floor — under 10K/year is almost certainly a parse miss.
      if (amount < 10_000) return null;
      const note = `Only interested in roles paying ≥ ${amount.toLocaleString(
        "en-US",
      )} ${currency} annually.`;
      // Any phrase that *describes* the floor (with or without "save")
      // should also flow through onModify so the visible draft picks
      // it up. The dispatcher decides whether modify_active is wired.
      return {
        spec: {
          key: "jobs.compensation.floor",
          value: { amount, currency, basis: "annual" },
          note,
        },
        alsoModifyActive: true,
      };
    },
  },
];

export function parseCommand(
  text: string,
  focus: FocusState,
  active: ActiveContextDescriptor | null = null,
): CommandIntent {
  const t = text.trim();
  if (!t) return { kind: "noop" };

  if (CLEAR_RE.test(t)) return { kind: "clear" };

  const openMatch = t.match(OPEN_RE);
  if (openMatch) {
    const rest = (openMatch[2] ?? "").trim();
    const kindMatch = KIND_KEYWORDS.find((k) => k.re.test(rest));
    if (kindMatch) {
      return {
        kind: "open",
        focusKind: kindMatch.focusKind,
        query: cleanQuery(rest, kindMatch.re),
      };
    }
  }

  // Action verbs only fire on short, verb-prefixed utterances when an
  // item is focused. A longer sentence that happens to begin with one
  // of these verbs goes to the natural-language path so "reply that
  // I'm not interested" isn't eaten as a bare "reply" command.
  if (focus) {
    const wordCount = t.split(/\s+/).filter((w) => w.length > 0).length;
    if (wordCount <= ACTION_MAX_WORDS) {
      for (const a of ACTION_VERBS) {
        if (a.re.test(t)) return { kind: "action", action: a.action };
      }
    }
  }

  // Preference extraction. The save phrase makes it explicit; even
  // without it we still pick up "I only want roles above 250K CAD" as
  // a saveable preference, because that's what the user actually
  // means — but we don't write to the durable store without also
  // applying the preference to the visible widget (the dispatcher
  // does the persist).
  const sawSavePhrase = SAVE_PHRASE.test(t);
  for (const tpl of PREFERENCE_TEMPLATES) {
    if (!tpl.guard.test(t)) continue;
    const out = tpl.extract(t);
    if (!out) continue;
    return {
      kind: "save_preference",
      preference: out.spec,
      // alsoModifyActive is true when either the template says so OR
      // there's an active modifiable context. We don't want to save a
      // preference *and* leave the visible draft stale.
      alsoModifyActive:
        (out.alsoModifyActive || isModifiable(active)) && isModifiable(active),
      hint: t,
    };
    // `sawSavePhrase` is reserved for future templates where the bare
    // statement isn't enough to confirm the intent — currently every
    // template fires confidently on its own, so the flag is unused.
    // Keeping the var for grep-ability of the future extension.
  }
  void sawSavePhrase;

  // Modify-active. The first-line filter is "input is not a known
  // verb / open / clear phrase and the active context exposes
  // onModify." This catches "make it more concise", "make this
  // warmer", "ask them whether this is remote", etc.
  if (isModifiable(active)) {
    return { kind: "modify_active", hint: t };
  }

  return { kind: "chat", text: t };
}

function cleanQuery(rest: string, kindRe: RegExp): string {
  return rest
    .replace(kindRe, " ")
    .replace(/\b(my|the|a|an|this|that|recent)\b/gi, " ")
    .replace(/\b(with|about|for|from|to)\b/gi, " ")
    .replace(/[?.!]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface MatchableEntry {
  id: string;
  label: string;
}

/**
 * Pick the best entry for a free-text query. Exact > prefix >
 * substring > word-overlap. Empty query returns the first entry —
 * matches "show recent transactions" or "show the job details" when
 * the user just wants the top item from the rail.
 */
export function findEntry<T extends MatchableEntry>(
  entries: readonly T[],
  query: string,
): T | null {
  if (entries.length === 0) return null;
  const q = query.trim().toLowerCase();
  if (!q) return entries[0] ?? null;
  return (
    entries.find((e) => e.label.toLowerCase() === q) ??
    entries.find((e) => e.label.toLowerCase().startsWith(q)) ??
    entries.find((e) => e.label.toLowerCase().includes(q)) ??
    bestWordOverlap(entries, q)
  );
}

function bestWordOverlap<T extends MatchableEntry>(
  entries: readonly T[],
  q: string,
): T | null {
  const qWords = q.split(/\s+/).filter((w) => w.length >= 2);
  if (qWords.length === 0) return null;
  let best: T | null = null;
  let bestScore = 0;
  for (const e of entries) {
    const label = e.label.toLowerCase();
    let score = 0;
    for (const w of qWords) if (label.includes(w)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best;
}

/**
 * Build a FocusSelection that satisfies the discriminated union for
 * any focus kind. Used by the parser→header glue once an entry is
 * matched.
 */
export function makeSelection(kind: FocusKind, id: string): FocusSelection {
  switch (kind) {
    case "gmail-message":
      return { kind, id };
    case "gmail-compose":
      return { kind, id: "new" };
    case "calendar-event":
      return { kind, id };
    case "drive-file":
      return { kind, id };
    case "drive-browse":
      return { kind, id };
    case "job":
      return { kind, id };
    case "bank-account":
      return { kind, id };
    case "approval":
      return { kind, id };
    case "profile":
      return { kind, id };
    case "people":
      return { kind, id };
    case "jobs-history":
      return { kind, id };
    case "phone":
      return { kind, id };
    case "health":
      return { kind, id };
    case "social":
      return { kind, id };
    case "calendar-upcoming":
    case "memory-search":
      // These kinds are dispatched exclusively by the backend chat
      // router (which supplies the payload). The client-side parser
      // never produces them — see WazHeader.focusCardToSelection.
      throw new Error(`makeSelection cannot construct kind=${kind} without a payload`);
  }
}
