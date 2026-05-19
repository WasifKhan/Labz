import type { FocusCard } from "@labz/contracts";

import type { AppConfig } from "../../../config.js";

/**
 * Identity-self pronouns and aliases. The classifier emits "self" in
 * the normal path, but we also catch direct mentions in case the
 * model returns a literal pronoun. Anything not on this list is
 * treated as an explicit email address.
 */
const SELF_TOKENS = new Set([
  "self",
  "me",
  "my",
  "mine",
  "myself",
  "i",
  "we",
  "us",
  "our",
  "ours",
  "ourselves",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves",
  "labeeb",
  "ai labeeb",
  "labz",
]);

const EMAIL_RE = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;

export interface ResolveComposeInput {
  to: string;
  subject: string;
  body: string;
}

export interface ResolveComposeOutput {
  ok: boolean;
  reason: string;
  focus: FocusCard | null;
}

/**
 * Deterministic Gmail-compose handler. Resolves "self" (and identity
 * aliases) to Labeeb's configured primary email; otherwise validates
 * the literal address. Never sends — only emits a focus card that
 * pre-fills the composer. The Send button still goes through the
 * existing ADR-0006 fresh-per-call approval card.
 */
export function resolveGmailCompose(
  config: AppConfig,
  input: ResolveComposeInput,
): ResolveComposeOutput {
  const primaryEmail = config.applicant.email?.trim();
  if (!primaryEmail) {
    return { ok: false, reason: "applicant-email-not-configured", focus: null };
  }
  const raw = input.to.trim();
  const lower = raw.toLowerCase();
  let resolved: string;
  if (SELF_TOKENS.has(lower)) {
    resolved = primaryEmail;
  } else if (EMAIL_RE.test(raw)) {
    resolved = raw;
  } else {
    // The classifier emitted something we don't recognise. Fall back
    // to self — chat-router-emitted compose is, by contract, on
    // Labeeb's behalf to himself or to a literal address.
    return { ok: false, reason: "to-not-recognised", focus: null };
  }
  const focus: FocusCard = {
    kind: "gmail-compose",
    to: resolved,
    subject: input.subject.slice(0, 200),
    body: input.body.slice(0, 4_000),
  };
  return { ok: true, reason: "ok", focus };
}
