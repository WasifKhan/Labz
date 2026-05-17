// Speech preparation — text-for-speech without semantic change.
//
// The Voice Agent prepares the response text for the active TTS
// adapter. The rules are simple:
//   - The on-screen reply is never modified by this module.
//   - The spoken form strips formatting that doesn't read aloud
//     (markdown emphasis, code fences, link syntax) and collapses
//     whitespace.
//   - Lines that overflow the profile's max utterance length are
//     truncated with an ellipsis — long voice readouts violate the
//     "concise / no narration" rule (see docs/product/home-layout.md
//     §3 "Voice responses").
//
// Truncation is by design semantic-preserving wrt the surface meaning
// of the response: the visible text always shows the full content; the
// spoken form only narrates the first ~240 characters.

import type { VoiceProfile } from "./profile";
import { applyPronunciationHintsForSpeech } from "./pronunciation";

const FENCE_BLOCK_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`([^`]+)`/g;
// Markdown link: [label](url) → label
const MD_LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g;
// Bare URL — read "link" instead of dictating a URL character-by-character.
const BARE_URL_RE = /https?:\/\/\S+/gi;
// Markdown emphasis markers: *, _, ~, # at line starts.
const EMPHASIS_RE = /[*_~]+/g;
const HEADING_RE = /^\s{0,3}#{1,6}\s+/gm;
// Collapse all whitespace runs (including newlines) to a single space.
const WHITESPACE_RUN_RE = /\s+/g;

/**
 * Strip formatting that does not read aloud cleanly. Preserves words
 * and punctuation; collapses whitespace.
 */
export function stripForSpeech(text: string): string {
  return text
    .replace(FENCE_BLOCK_RE, " ")
    .replace(INLINE_CODE_RE, "$1")
    .replace(MD_LINK_RE, "$1")
    .replace(BARE_URL_RE, "link")
    .replace(HEADING_RE, "")
    .replace(EMPHASIS_RE, "")
    .replace(WHITESPACE_RUN_RE, " ")
    .trim();
}

/**
 * Truncate to the profile's max utterance length without splitting a
 * word when possible. Adds a trailing ellipsis on truncation.
 */
export function truncateToProfile(text: string, profile: VoiceProfile): string {
  const limit = profile.maxUtteranceChars;
  if (text.length <= limit) return text;
  const slice = text.slice(0, Math.max(1, limit - 1));
  // Walk back to the last space to avoid cutting mid-word.
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(limit * 0.6) ? slice.slice(0, lastSpace) : slice;
  return cut.trimEnd() + "…";
}

/**
 * Prepare text for the active TTS adapter. Returns null when the input
 * yields no spoken content (empty / whitespace-only / formatting-only).
 */
export function prepareForSpeech(
  text: string,
  profile: VoiceProfile,
): string | null {
  if (typeof text !== "string") return null;
  const stripped = stripForSpeech(text);
  if (stripped.length === 0) return null;
  return truncateToProfile(applyPronunciationHintsForSpeech(stripped), profile);
}
