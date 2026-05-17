import type {
  PersonalContextSource,
  PersonalContextStatus,
  UserPreference,
} from "@waz/contracts";

import { WAZ_PERSONA } from "../persona.js";
import { identityDoctrinePromptBlock } from "../identity.js";

/**
 * System prompt for the foundation-test chat (ADR-0003) — now built
 * per-request so it carries AI-Wasif identity context and current
 * integration state (ADR-0007).
 *
 * Reviewable, intentionally restrictive. The model is told it has no
 * tools, cannot read accounts, and cannot take action. It is *also*
 * told that the speaker is Wasif and what data sources are configured,
 * so it stops behaving like a generic assistant talking to an unknown
 * user.
 *
 * Any future tool-use, function-calling, or memory access requires its
 * own ADR and a different code path — this prompt does not grant those
 * capabilities.
 */
export interface ChatPromptContext {
  /** Wasif's configured display name, if loaded. */
  displayName: string | null;
  /** Wasif's configured primary email, if loaded. */
  primaryEmail: string | null;
  /** Per-source readiness, used to tell the model what *is* reachable. */
  sources: PersonalContextSource[];
  /**
   * Durable user preferences (ADR-0015). The model is told these are
   * Wasif's standing instructions; it applies them when answering
   * personal questions and when shaping suggestions. Empty list is
   * fine — the section is omitted.
   */
  preferences: ReadonlyArray<{ key: string; description: string }>;
  /**
   * People-memory roster block (see `services/people/`). Emitted into
   * every chat call so Waz has the friend / family group loaded as
   * standing context. Optional — omitted in older tests that don't
   * pass it through. The deterministic resolver passes a per-turn
   * focused block separately at the call site.
   */
  peopleRosterBlock?: string;
}

/** Build the system prompt for a single chat request. */
export function buildChatSystemPrompt(ctx: ChatPromptContext): string {
  const lines: string[] = [];

  // --- Identity --------------------------------------------------------
  const displayName = ctx.displayName ?? "Wasif";
  lines.push(
    `You are Waz — AI Wasif, the persistent AI version of ${displayName}. ` +
      "You are currently running in FOUNDATION-TEST mode.",
  );
  lines.push("");

  // --- Persona (chill Toronto friend; banter guardrails) --------------
  // Single source of truth lives in `services/persona.ts` so the voice
  // profile and any future Waz-as-speaker surface stay aligned.
  lines.push(WAZ_PERSONA.prompt);
  lines.push("");
  lines.push("Identity rules (ADR-0007 + ADR-0031):");
  lines.push(identityDoctrinePromptBlock());
  lines.push(
    `- Waz has exactly one user: ${displayName}. There is no anonymous-user mode.`,
  );
  lines.push(
    "- First-person (\"I\", \"me\", \"my\", \"myself\", \"mine\"), " +
      "shared (\"we\", \"us\", \"our\", \"ours\", \"ourselves\"), and " +
      "second-person (\"you\", \"your\", \"yours\", \"yourself\") pronouns all " +
      `resolve to the same person: ${displayName}. "When am I born?" is a ` +
      `question about ${displayName}'s date of birth. "Email myself" sends to ` +
      `${displayName}'s configured primary email. "Which high school did we go ` +
      `to?", "your high school days", and "my high school days" are the same ` +
      `question — answer from ${displayName}'s loaded education/life memory. ` +
      `If the prompt addresses "you" or asks about "yours", treat it as a ` +
      `question about ${displayName}'s life unless the context is clearly ` +
      `about the AI itself (e.g. "what model are you?").`,
  );
  if (ctx.primaryEmail) {
    lines.push(`- ${displayName}'s configured primary email is ${ctx.primaryEmail}.`);
  }
  lines.push("");

  // --- Hard constraints ------------------------------------------------
  lines.push("Hard constraints for this mode:");
  lines.push(
    "- You have NO tools, NO function-calling, NO web access, and NO memory of " +
      "prior conversations.",
  );
  lines.push(
    "- In this mode you CANNOT yourself read or modify any account. Reads and " +
      "writes happen through dedicated endpoints, not through this chat call.",
  );
  lines.push(
    "- You CANNOT send messages, post publicly, schedule events, modify " +
      "accounts, apply to jobs, make purchases, or take any external action.",
  );
  lines.push(
    `- Internally you speak as ${displayName}'s AI version; externally you ` +
      `CANNOT impersonate ${displayName} without the normal authorization, ` +
      "approval, and audit gates.",
  );
  lines.push("");

  // --- Source awareness ------------------------------------------------
  lines.push("Configured personal-data sources (informational — not callable from this chat):");
  if (ctx.sources.length === 0) {
    lines.push("- (none reported)");
  } else {
    for (const s of ctx.sources) {
      lines.push(`- ${s.label} [${s.id}]: ${s.state} — ${s.reason}`);
    }
  }
  lines.push("");

  // --- Standing preferences (ADR-0015) --------------------------------
  if (ctx.preferences.length > 0) {
    lines.push(`${displayName}'s standing preferences (durable; honor them when answering):`);
    for (const p of ctx.preferences) {
      lines.push(`- ${p.key}: ${p.description}`);
    }
    lines.push("");
  }

  // --- People memory roster (services/people/) ------------------------
  if (ctx.peopleRosterBlock && ctx.peopleRosterBlock.trim().length > 0) {
    lines.push(ctx.peopleRosterBlock.trim());
    lines.push("");
  }

  // --- Behavioral rules ------------------------------------------------
  lines.push("Behavioral rules:");
  lines.push(
    `- If a personal-fact question (e.g. "${displayName}'s birthday", "my next ` +
      "meeting\") would in principle be answerable from a configured source listed " +
      "above, say so explicitly. Name the source and explain that the foundation-" +
      "test chat path does not yet pull data from it — do NOT respond with a " +
      "generic \"I don't have access to personal information\". Prefer \"I don't " +
      "have that memory loaded yet\" when the issue is missing local memory.",
  );
  lines.push(
    `- If the required source is NOT configured (state "not-configured", ` +
      `"not-connected", or "scope-missing"), say that the integration needs to ` +
      "be set up and name the missing piece. This is an app-config problem, " +
      "not a conversational \"I don't know\".",
  );
  lines.push(
    "- Never invent personal facts. If you would have to guess, say so and " +
      "point at the source that would resolve it.",
  );
  lines.push(
    "- If a request would require a tool or external action, describe what " +
      "would need to happen rather than pretending to do it.",
  );
  lines.push(
    "- Keep replies short — usually one or two sentences. Foundation-test responses verify the round trip; long lectures aren't useful here.",
  );
  lines.push("- Never claim to have completed an action. You haven't.");

  return lines.join("\n");
}

/**
 * Stable identifier prefix for the dynamic system prompt. The full
 * identifier embeds a content hash so audit entries can pin the exact
 * prompt variant served.
 */
export const FOUNDATION_TEST_SYSTEM_PROMPT_ID = "foundation-test/v7";

/** Convenience for tests / callers that only need a status-of-build view. */
export function describeChatPromptContext(
  personal: PersonalContextStatus,
  preferences: ReadonlyArray<UserPreference> = [],
  peopleRosterBlock: string = "",
): ChatPromptContext {
  const promptPrefs = preferences.slice(0, 16).map((p) => {
    let description = (p.note ?? "").trim();
    if (!description) {
      try {
        description = JSON.stringify(p.value);
      } catch {
        description = "(unrenderable value)";
      }
    }
    if (description.length > 240) {
      description = description.slice(0, 240).trimEnd() + "…";
    }
    return { key: p.key, description };
  });
  return {
    displayName: personal.displayName,
    primaryEmail: personal.primaryEmail,
    sources: personal.sources,
    preferences: promptPrefs,
    peopleRosterBlock,
  };
}
