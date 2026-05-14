import type { FocusKind, FocusSelection, FocusState } from "../focus/types";

/**
 * Tiny intent parser for command-first input.
 *
 * The grammar is intentionally narrow — Waz is Wasif-only software,
 * not a generic NLU surface. When the parser doesn't recognise an
 * intent, it falls back to a plain `chat` intent and the input is
 * sent to /api/chat as usual.
 *
 * Intents:
 *   - `action`  — operate on the currently focused item (send, draft,
 *                 apply, cancel).
 *   - `open`    — find an item by kind + free-text query and focus it.
 *   - `clear`   — clear the active focus.
 *   - `chat`    — anything else; sent to the chat endpoint.
 *   - `noop`    — empty input.
 */
export type CommandIntent =
  | { kind: "action"; action: "draft" | "send" | "apply" | "cancel" }
  | { kind: "open"; focusKind: FocusKind; query: string }
  | { kind: "clear" }
  | { kind: "chat"; text: string }
  | { kind: "noop" };

const ACTION_PATTERNS: Array<{
  re: RegExp;
  action: "draft" | "send" | "apply" | "cancel";
}> = [
  // Cancel runs first so phrases like "discard draft" or "cancel send"
  // resolve to cancel rather than the verb in the second word.
  { re: /\b(cancel|discard( draft)?|abort|close( this)?)\b/i, action: "cancel" },
  // Send wins over draft when both terms appear ("send the draft").
  {
    re: /\b(send( it| the email| reply| draft| this)?|deliver( it| the email)?)\b/i,
    action: "send",
  },
  {
    re: /\b(draft|write|prepare( a)?( reply| draft| response)?|reply|respond)\b/i,
    action: "draft",
  },
  { re: /\b(apply( to this( job)?| now)?|submit( application)?)\b/i, action: "apply" },
];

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

export function parseCommand(text: string, focus: FocusState): CommandIntent {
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

  // Action verbs only fire when there's an active focus — otherwise
  // "send the email" with no email selected becomes a chat fallback
  // (Waz can answer or ask which email).
  if (focus) {
    for (const a of ACTION_PATTERNS) {
      if (a.re.test(t)) return { kind: "action", action: a.action };
    }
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
    case "calendar-event":
      return { kind, id };
    case "drive-file":
      return { kind, id };
    case "job":
      return { kind, id };
    case "bank-account":
      return { kind, id };
    case "approval":
      return { kind, id };
  }
}
