/**
 * People memory service.
 *
 * Wraps the static {@link PEOPLE_PROFILES} registry into a reusable
 * lookup + prompt-builder seam. Used by the chat path to:
 *
 *   1. Pre-load a roster block into the system prompt at boot, so Labz
 *      knows the group exists even on a cold-start prompt.
 *
 *   2. Run a deterministic, per-prompt resolver that detects which
 *      person (or persons) the user is asking about — by canonical
 *      name, nickname/alias, indirect trait ("the virgin in the
 *      group"), or group-level superlative ("our favourite cousin").
 *
 *   3. Detect the tone Labeeb is asking in (joking / serious / private
 *      / neutral) so the LLM picks the right packet from the profile.
 *
 * The service does not generate the final response — it builds a
 * structured "focused people context" block that the chat system
 * prompt absorbs. The LLM still writes the reply, using the persona
 * voice. This keeps responses natural and varied across asks.
 */

import type { PeopleListResponse, PersonSummary } from "@labz/contracts";

import type { AuditLog } from "../audit.js";
import { auditAction, authorize } from "../permissions.js";

import {
  buildGroupTraitIndex,
  GROUP_SUPERLATIVES,
  PEOPLE_PROFILES,
  type GroupSuperlative,
  type GroupTraitMatch,
  type PersonProfile,
} from "./registry.js";

export type ToneMode = "joking" | "serious" | "private" | "neutral";

export interface PersonMatch {
  profile: PersonProfile;
  /** How this profile was matched: alias, trait, or superlative. */
  matchKind: "alias" | "trait" | "superlative";
  /** Specific token/phrase that triggered the match. */
  matchPhrase: string;
  /**
   * Set when the same surface form (e.g. "Tariq") matches more than
   * one profile in the registry. The chat prompt uses this to ask Labz
   * to disambiguate instead of guessing.
   */
  ambiguousWith: readonly string[];
}

export interface PeopleLookupResult {
  /** Every profile that matched the prompt. */
  matches: readonly PersonMatch[];
  /** Detected tone mode for this turn. */
  toneMode: ToneMode;
  /** Human-readable reason for the tone choice (used in diagnostics). */
  toneReason: string;
}

const SERIOUS_PHRASES = [
  "serious note",
  "on a serious note",
  "seriously",
  "for real",
  "no jokes",
  "no joking",
  "be serious",
  "actually",
  "honestly",
  "real talk",
  "real-talk",
];

const PRIVATE_PHRASES = [
  "something private",
  "tell me something private",
  "what's something only we know",
  "only we know",
  "between us",
  "off the record",
  "private",
];

const JOKING_PHRASES = [
  "roast",
  "joke",
  "joking",
  "funny",
  "make fun",
  "chirp",
];

const BEST_FRIEND_SUPERLATIVE_PHRASES = new Set([
  "best friend",
  "best friends",
]);

export interface PeopleMemoryServiceOptions {
  profiles?: readonly PersonProfile[];
  superlatives?: readonly GroupSuperlative[];
  /**
   * Audit log for the read-only inspection endpoint. Optional —
   * older tests construct the service without one, in which case
   * `listForApi` falls back to a synthesized audit id and skips
   * persistence.
   */
  audit?: AuditLog | null;
}

export class PeopleMemoryService {
  private readonly profiles: readonly PersonProfile[];
  private readonly superlatives: readonly GroupSuperlative[];
  private readonly traitIndex: readonly GroupTraitMatch[];
  private readonly aliasIndex: ReadonlyMap<string, readonly string[]>;
  private readonly idIndex: ReadonlyMap<string, PersonProfile>;
  private readonly audit: AuditLog | null;

  constructor(opts: PeopleMemoryServiceOptions = {}) {
    this.profiles = opts.profiles ?? PEOPLE_PROFILES;
    this.superlatives = opts.superlatives ?? GROUP_SUPERLATIVES;
    this.audit = opts.audit ?? null;
    this.traitIndex = buildGroupTraitIndex(this.profiles);

    const idIdx = new Map<string, PersonProfile>();
    const aliasIdx = new Map<string, string[]>();
    for (const profile of this.profiles) {
      idIdx.set(profile.id, profile);
      for (const alias of profile.aliases) {
        const key = alias.toLowerCase().trim();
        if (!key) continue;
        const list = aliasIdx.get(key) ?? [];
        list.push(profile.id);
        aliasIdx.set(key, list);
      }
    }
    this.idIndex = idIdx;
    this.aliasIndex = aliasIdx;
  }

  /** Returns every profile in the registry. */
  list(): readonly PersonProfile[] {
    return this.profiles;
  }

  /**
   * Public, inspection-safe view of the roster. Strips the joking /
   * private / serious / warm packets and the tone style — those are
   * chat-system-prompt material only.
   */
  summarize(): Array<{
    id: string;
    canonicalName: string;
    aliases: string[];
    group: PersonProfile["group"];
    relationshipCategory: string;
    relationshipSummary: string;
    traits: string[];
    surfaceOnlyWhenAsked: boolean;
    safety: string[];
  }> {
    return this.profiles.map((p) => ({
      id: p.id,
      canonicalName: p.canonicalName,
      aliases: [...p.aliases],
      group: p.group,
      relationshipCategory: p.relationshipCategory,
      relationshipSummary: p.relationshipSummary,
      traits: [...p.traits],
      surfaceOnlyWhenAsked: Boolean(p.surfaceOnlyWhenAsked),
      safety: [...p.safety],
    }));
  }

  /** Returns the profile with the given id, or null. */
  get(id: string): PersonProfile | null {
    return this.idIndex.get(id) ?? null;
  }

  /**
   * Read-only API view (ADR-0034 §7). Audits a single
   * `labz.people.read` entry per call and returns the public summary
   * shape consumed by `GET /api/people`. Never includes the per-
   * person joking / private / serious / warm packets.
   */
  listForApi(): PeopleListResponse {
    const outcome = authorize({ kind: "user", id: "labeeb" }, "labz.people.read");
    if (outcome.decision !== "allow") {
      throw new Error(`people.read no longer authorized: ${outcome.decision}`);
    }
    const action = outcome.action;
    const people: PersonSummary[] = this.summarize();
    const entry = this.audit
      ? auditAction(this.audit, {
          actor: "backend.services.people",
          actionClass: action.actionClass,
          target: "people:roster",
          outcome: "success",
          detail: {
            op: "list",
            count: people.length,
            friends: people.filter((p) => p.group === "friends").length,
            family: people.filter((p) => p.group === "family").length,
          },
        })
      : null;
    return {
      generatedAt: new Date().toISOString(),
      auditId: entry?.id ?? "local",
      count: people.length,
      people,
    };
  }

  /** Returns every profile whose canonical name matches `name`. */
  findByName(name: string): readonly PersonProfile[] {
    const key = name.toLowerCase().trim();
    const ids = this.aliasIndex.get(key) ?? [];
    return ids.map((id) => this.idIndex.get(id)!).filter(Boolean);
  }

  /**
   * Deterministic, server-side resolver. Returns all profiles the
   * prompt references, plus the detected tone mode. Never calls the
   * LLM. Never throws.
   */
  lookup(rawPrompt: string): PeopleLookupResult {
    const text = normalize(rawPrompt);
    if (!text) {
      return { matches: [], toneMode: "neutral", toneReason: "empty-prompt" };
    }

    const tone = detectToneMode(text);
    const matches: PersonMatch[] = [];
    const seenIds = new Set<string>();

    // 1) Alias / canonical-name matches — scan over tokens and
    //    multi-word aliases. Multi-word first so "nerj the virj"
    //    wins over "nerj".
    const sortedAliases = Array.from(this.aliasIndex.keys()).sort(
      (a, b) => b.length - a.length,
    );
    for (const alias of sortedAliases) {
      if (!aliasAppears(text, alias)) continue;
      const ids = this.aliasIndex.get(alias) ?? [];
      const others = ids.length > 1 ? ids : [];
      for (const id of ids) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const profile = this.idIndex.get(id)!;
        matches.push({
          profile,
          matchKind: "alias",
          matchPhrase: alias,
          ambiguousWith: others.filter((other) => other !== id),
        });
      }
    }

    // 2) Group-level superlatives, e.g. "favourite cousin" → Rayan.
    for (const sup of this.superlatives) {
      if (!text.includes(sup.phrase)) continue;
      if (seenIds.has(sup.profileId)) continue;
      const profile = this.idIndex.get(sup.profileId);
      if (!profile) continue;
      seenIds.add(sup.profileId);
      matches.push({
        profile,
        matchKind: "superlative",
        matchPhrase: sup.phrase,
        ambiguousWith: [],
      });
    }

    // 3) Trait-level indirect matches, e.g. "who's the virgin in the
    //    group?" → Neerajen.
    for (const entry of this.traitIndex) {
      if (!traitAppears(text, entry.trait)) continue;
      for (const id of entry.profileIds) {
        if (seenIds.has(id)) continue;
        const profile = this.idIndex.get(id);
        if (!profile) continue;
        seenIds.add(id);
        matches.push({
          profile,
          matchKind: "trait",
          matchPhrase: entry.trait,
          ambiguousWith: entry.profileIds.filter((other) => other !== id),
        });
      }
    }

    return {
      matches,
      toneMode: tone.mode,
      toneReason: tone.reason,
    };
  }

  /**
   * Stable, low-token roster block. Always included in the chat
   * system prompt so Labz has the full group / family list available
   * even when no one is directly named in the turn.
   */
  buildRosterPromptBlock(): string {
    const friends = this.profiles.filter((p) => p.group === "friends");
    const family = this.profiles.filter((p) => p.group === "family");
    const others = this.profiles.filter((p) => p.group === "other");
    const lines: string[] = [
      "People we know (use SHARED \"our\" identity language: \"our friend\", \"our cousin\", \"we met him\". Never \"your friend\", \"my friend\", or \"Labeeb's friend\"):",
    ];
    if (friends.length > 0) {
      lines.push("Friend group (banter-friendly):");
      for (const p of friends) lines.push(`- ${rosterLine(p)}`);
    }
    if (family.length > 0) {
      lines.push("Family (warm-by-default):");
      for (const p of family) lines.push(`- ${rosterLine(p)}`);
    }
    if (others.length > 0) {
      lines.push("Other:");
      for (const p of others) lines.push(`- ${rosterLine(p)}`);
    }
    lines.push(
      "Rule for friends: playful roast energy is welcome and should be blunt, not sanitized. Open with the roast first, then maybe a real fact. Friend-group banter is part of the friendship.",
    );
    lines.push(
      "Best-friend privacy rule: for Rohit, Tariq, or any \"best friend(s)\" lookup, do not volunteer the protected close-friend label unless Labeeb asks seriously / for real / no jokes. In casual mode, answer with the person and talk smack first.",
    );
    lines.push(
      "Rule for family: warm and loving by default. Loving teasing is OK if it clearly reads as affection; back off the moment Labeeb sounds serious.",
    );
    lines.push(
      "Rule for both: if Labeeb asks \"on a serious note\" (or similar), drop the jokes and answer plainly with the relationship's real importance.",
    );
    return lines.join("\n");
  }

  /**
   * Per-turn focused block, included only when {@link lookup} matched
   * one or more people. Tells the LLM which packet (joking / serious /
   * private / warm) to read from and which guardrails apply.
   */
  buildFocusedPromptBlock(result: PeopleLookupResult): string {
    if (result.matches.length === 0) return "";
    const lines: string[] = [
      `Focused people context for this turn (tone mode: ${result.toneMode}; ${result.toneReason}):`,
    ];
    for (const m of result.matches) {
      lines.push(...renderPersonForTurn(m, result.toneMode));
    }
    lines.push(
      "Use these notes to write a natural reply in Labz's voice — do not read the bullets verbatim. Vary the wording across asks.",
    );
    return lines.join("\n");
  }
}

function rosterLine(p: PersonProfile): string {
  const traits = p.traits.length > 0 ? ` [traits: ${p.traits.join(", ")}]` : "";
  return `${p.canonicalName} (${p.relationshipCategory})${traits} — ${p.relationshipSummary}`;
}

function renderPersonForTurn(match: PersonMatch, tone: ToneMode): string[] {
  const { profile } = match;
  const out: string[] = [];
  out.push(
    `• ${profile.canonicalName} [${profile.id}] — ${profile.group}, ${profile.relationshipCategory}.`,
  );
  out.push(`  Relationship: ${profile.relationshipSummary}`);
  if (match.ambiguousWith.length > 0) {
    out.push(
      `  Disambiguation: the name "${profile.canonicalName}" also matches ${match.ambiguousWith.join(", ")}. If the turn is ambiguous, ask Labeeb which one he means.`,
    );
  }
  out.push(`  Match: ${match.matchKind} (\"${match.matchPhrase}\").`);
  const effective = resolveEffectiveTone(tone, profile.toneDefault);
  out.push(`  Active tone packet: ${effective}.`);
  out.push(`  Tone style: ${profile.toneStyle}`);
  if (bestFriendPrivacyApplies(match, effective)) {
    out.push(
      "  Best-friend privacy: do NOT use the protected close-friend label in this reply, even if the match phrase used \"best friend(s)\". Open with playful smack talk and only give non-label facts.",
    );
  }
  switch (effective) {
    case "serious":
      out.push(`  Serious response: ${profile.serious}`);
      break;
    case "private":
      if (profile.private.length > 0) {
        out.push("  Private-mode notes:");
        for (const note of profile.private) out.push(`    - ${note}`);
      } else {
        out.push(`  Private-mode notes: (none beyond the warm/joking packet — fall back to ${profile.warm})`);
      }
      break;
    case "joking":
      if (profile.joking.length > 0) {
        out.push("  Joking-mode notes (roast / banter material; lead with one, then maybe a fact):");
        for (const note of profile.joking) out.push(`    - ${note}`);
      } else {
        out.push(
          `  Joking-mode notes: (none in the profile — keep it light and warm; fall back to ${profile.warm})`,
        );
      }
      break;
    case "warm":
      out.push(`  Warm response: ${profile.warm}`);
      break;
    case "neutral":
      out.push(`  Neutral default: ${profile.warm}`);
      break;
  }
  if (profile.safety.length > 0) {
    out.push("  Safety:");
    for (const s of profile.safety) out.push(`    - ${s}`);
  }
  if (profile.surfaceOnlyWhenAsked) {
    out.push("  Surface-rule: only mention this person when Labeeb asks directly.");
  }
  return out;
}

type EffectiveTone = "serious" | "private" | "joking" | "warm" | "neutral";

function resolveEffectiveTone(detected: ToneMode, fallback: PersonProfile["toneDefault"]): EffectiveTone {
  if (detected === "serious") return "serious";
  if (detected === "private") return "private";
  if (detected === "joking") return "joking";
  return fallback;
}

function bestFriendPrivacyApplies(match: PersonMatch, tone: EffectiveTone): boolean {
  if (tone === "serious") return false;
  if (match.profile.id === "rohit" || match.profile.id === "tariq-friend") return true;
  return match.matchKind === "superlative" && BEST_FRIEND_SUPERLATIVE_PHRASES.has(match.matchPhrase);
}

function detectToneMode(text: string): { mode: ToneMode; reason: string } {
  if (PRIVATE_PHRASES.some((p) => text.includes(p))) {
    return { mode: "private", reason: "matched private-mode phrase" };
  }
  if (SERIOUS_PHRASES.some((p) => text.includes(p))) {
    return { mode: "serious", reason: "matched serious-mode phrase" };
  }
  if (JOKING_PHRASES.some((p) => text.includes(p))) {
    return { mode: "joking", reason: "matched joking-mode phrase" };
  }
  return { mode: "neutral", reason: "no tone override detected" };
}

function aliasAppears(text: string, alias: string): boolean {
  // Whole-word match. Allows multi-word aliases ("nerj the virj")
  // because we test the full alias string against word boundaries.
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return re.test(text);
}

function traitAppears(text: string, trait: string): boolean {
  const escaped = trait.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return re.test(text);
}

function normalize(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ");
}

export { PEOPLE_PROFILES } from "./registry.js";
export type { PersonProfile, GroupSuperlative } from "./registry.js";
