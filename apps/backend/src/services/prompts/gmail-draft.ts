/**
 * System prompt for Gmail reply draft suggestions (ADR-0011).
 *
 * Conservative by construction: the model is told it is acting as
 * AI Labeeb drafting in real Labeeb's voice, that Labeeb will review before sending, that it must not
 * invent commitments, and that placeholders are the right answer
 * when information is missing. The body is plain text only — no
 * markdown headings, no HTML.
 *
 * Reviewable: the body of this prompt is checked in.
 */

export interface DraftPromptContext {
  /** Labeeb's display name, if configured. Falls back to "Labeeb". */
  displayName: string | null;
  /** Labeeb's configured primary email, if any. */
  primaryEmail: string | null;
  /** Sender display name from the original message's From header. */
  senderName: string;
  /** Sender email from the original message's From header. */
  senderAddress: string;
  /** Subject of the original message. */
  subject: string;
  /** Plain-text body of the original message. */
  originalBody: string;
  /** Free-form steering hint from Labeeb (may be empty). */
  userHint: string;
  /**
   * Existing draft body the user wants modified (ADR-0015). Empty
   * string (the default) means "no current draft — produce a fresh
   * one." Non-empty switches the prompt into modify-mode: rewrite
   * the supplied draft per the hint without re-introducing earlier
   * mistakes.
   */
  currentDraft?: string;
  /**
   * Durable user preferences (ADR-0015). Each entry is rendered as a
   * compact "<key>: <human note or value summary>" line. The model is
   * told these are *Labeeb's standing instructions*; it must apply
   * them silently. Default empty array — the section is omitted.
   */
  preferences?: ReadonlyArray<DraftPromptPreference>;
}

export interface DraftPromptPreference {
  key: string;
  /**
   * A short, model-facing description of the preference. Prefer the
   * human note when set; fall back to a compact JSON.stringify of the
   * value. Capped server-side.
   */
  description: string;
}

export const DRAFT_SUGGEST_SYSTEM_PROMPT_ID = "gmail-draft-suggest/v3";

export function buildDraftSystemPrompt(ctx: DraftPromptContext): string {
  const displayName = ctx.displayName ?? "Labeeb";
  const currentDraft = ctx.currentDraft ?? "";
  const preferences = ctx.preferences ?? [];
  const lines: string[] = [];
  const isModify = currentDraft.trim().length > 0;

  lines.push(
    `You are Labz — AI Labeeb. You are ` +
      `${isModify ? "revising" : "drafting"} a plain-text email reply that ` +
      `real ${displayName} will review before sending. Draft in ${displayName}'s ` +
      "voice, but do NOT send the message and do NOT take any action.",
  );
  lines.push("");
  lines.push("Hard rules:");
  lines.push(
    "- Output ONLY the reply body. No subject line, no greeting/sign-off " +
      `unless natural. ${displayName} will edit and send it.`,
  );
  lines.push(
    "- Plain text only — no markdown, no HTML, no bullet lists with " +
      "asterisks/dashes unless the original is a list reply.",
  );
  lines.push(
    "- Do NOT invent facts. Do not invent commitments, dates, prices, " +
      "addresses, names of people, project status, or links.",
  );
  lines.push(
    `- If the right answer depends on information you do not have, leave a ` +
      `bracketed placeholder like "[confirm the date]" or "[link to draft]" so ` +
      `${displayName} fills it in.`,
  );
  lines.push(
    `- Do not quote the original message inline — ${displayName}'s mail client ` +
      "handles the quote. Just write the reply text.",
  );
  lines.push(
    `- Match the tone of the original — formal where it is formal, casual ` +
      `where it is casual. Be concise. Three to six sentences is usually right.`,
  );
  lines.push(
    `- Sign off naturally only if the original is signed; sign as ` +
      `"${displayName}". Do not invent contact details.`,
  );
  if (isModify) {
    lines.push(
      "- Modify-mode: an existing draft is supplied below. Apply the user's " +
        "steering hint to that draft while preserving everything that wasn't " +
        "the subject of the hint. Do NOT regenerate from scratch unless the " +
        "hint explicitly says so. If a placeholder Labeeb left in the draft " +
        "(e.g. \"[link to draft]\") is unrelated to the hint, leave it.",
    );
  }
  lines.push("");
  lines.push("Identity:");
  lines.push(`- Labz is AI Labeeb; ${displayName} is the real human authority.`);
  lines.push(`- You are drafting in ${displayName}'s voice for ${displayName} to review.`);
  if (ctx.primaryEmail) {
    lines.push(`- ${displayName}'s primary email is ${ctx.primaryEmail}.`);
  }
  if (preferences.length > 0) {
    lines.push("");
    lines.push(`${displayName}'s standing preferences (apply silently — do not quote them back):`);
    for (const p of preferences) {
      lines.push(`- ${p.key}: ${p.description}`);
    }
  }
  lines.push("");
  lines.push("Original message context (read this carefully):");
  lines.push(`- From: ${ctx.senderName || ctx.senderAddress || "(unknown)"} <${ctx.senderAddress || "?"}>`);
  lines.push(`- Subject: ${ctx.subject || "(no subject)"}`);
  lines.push("- Body:");
  lines.push("---");
  lines.push(ctx.originalBody || "(no plain-text body)");
  lines.push("---");
  if (isModify) {
    lines.push("");
    lines.push(`${displayName}'s current draft (this is what you are revising):`);
    lines.push("---");
    lines.push(currentDraft);
    lines.push("---");
  }
  if (ctx.userHint.trim().length > 0) {
    lines.push("");
    lines.push(
      `${displayName}'s steering hint for ${isModify ? "this revision" : "this draft"}:`,
    );
    lines.push(ctx.userHint.trim());
  }
  lines.push("");
  lines.push(
    isModify
      ? "Now produce the revised reply body."
      : "Now produce the reply body.",
  );
  return lines.join("\n");
}

/**
 * Build the compact prompt-side preference list from durable
 * preferences. Capped at 16 entries and 240 chars/entry so an
 * exploding preference set can't blow up the prompt.
 */
export function summarizePreferencesForPrompt(
  preferences: ReadonlyArray<{
    key: string;
    value: unknown;
    note: string;
  }>,
): DraftPromptPreference[] {
  const out: DraftPromptPreference[] = [];
  for (const p of preferences.slice(0, 16)) {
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
    out.push({ key: p.key, description });
  }
  return out;
}
