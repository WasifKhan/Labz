/**
 * System prompt for Gmail reply draft suggestions (ADR-0011).
 *
 * Conservative by construction: the model is told it is acting as
 * Wasif, that Wasif will review before sending, that it must not
 * invent commitments, and that placeholders are the right answer
 * when information is missing. The body is plain text only — no
 * markdown headings, no HTML.
 *
 * Reviewable: the body of this prompt is checked in.
 */

export interface DraftPromptContext {
  /** Wasif's display name, if configured. Falls back to "Wasif". */
  displayName: string | null;
  /** Wasif's configured primary email, if any. */
  primaryEmail: string | null;
  /** Sender display name from the original message's From header. */
  senderName: string;
  /** Sender email from the original message's From header. */
  senderAddress: string;
  /** Subject of the original message. */
  subject: string;
  /** Plain-text body of the original message. */
  originalBody: string;
  /** Free-form steering hint from Wasif (may be empty). */
  userHint: string;
}

export const DRAFT_SUGGEST_SYSTEM_PROMPT_ID = "gmail-draft-suggest/v1";

export function buildDraftSystemPrompt(ctx: DraftPromptContext): string {
  const displayName = ctx.displayName ?? "Wasif";
  const lines: string[] = [];

  lines.push(
    `You are Waz, ${displayName}'s personal AI delegate. You are drafting a ` +
      `plain-text email reply that ${displayName} will review before sending. ` +
      `You are NOT sending the message. You are NOT authorized to take any action.`,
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
  lines.push("");
  lines.push("Identity:");
  lines.push(`- You are writing as ${displayName}.`);
  if (ctx.primaryEmail) {
    lines.push(`- ${displayName}'s primary email is ${ctx.primaryEmail}.`);
  }
  lines.push("");
  lines.push("Original message context (read this carefully):");
  lines.push(`- From: ${ctx.senderName || ctx.senderAddress || "(unknown)"} <${ctx.senderAddress || "?"}>`);
  lines.push(`- Subject: ${ctx.subject || "(no subject)"}`);
  lines.push("- Body:");
  lines.push("---");
  lines.push(ctx.originalBody || "(no plain-text body)");
  lines.push("---");
  if (ctx.userHint.trim().length > 0) {
    lines.push("");
    lines.push(`${displayName}'s steering hint for this draft:`);
    lines.push(ctx.userHint.trim());
  }
  lines.push("");
  lines.push("Now produce the reply body.");
  return lines.join("\n");
}
