export interface PassiveVoiceCandidate {
  accepted: boolean;
  command: string;
}

const WAKE_PATTERNS = [
  /^(?:hey|yo|okay|ok|hi|hello)?\s*labz[,\s:;-]*/i,
  /^(?:hey|yo|okay|ok|hi|hello)?\s+ai\s+labeeb[,\s:;-]*/i,
];

const QUESTION_STARTERS = new Set([
  "what",
  "when",
  "where",
  "why",
  "how",
  "who",
  "which",
  "can",
  "could",
  "would",
  "will",
  "should",
  "did",
  "do",
  "does",
  "is",
  "are",
  "am",
]);

const COMMAND_STARTERS = new Set([
  "apply",
  "archive",
  "cancel",
  "check",
  "clear",
  "close",
  "draft",
  "email",
  "explain",
  "find",
  "mark",
  "modify",
  "open",
  "read",
  "reply",
  "save",
  "search",
  "send",
  "show",
  "summarize",
  "tell",
  "update",
  "write",
]);

/**
 * Passive listening is allowed to hear background speech, but it is
 * not allowed to act on it unless it looks directly addressed to Labz
 * and shaped like a prompt / command. This is intentionally local and
 * deterministic so ambient transcripts are dropped before any backend
 * call.
 */
export function passiveVoiceCandidate(rawTranscript: string): PassiveVoiceCandidate {
  const transcript = normalizeTranscript(rawTranscript);
  if (!transcript) return { accepted: false, command: "" };

  let command = "";
  for (const pattern of WAKE_PATTERNS) {
    if (pattern.test(transcript)) {
      command = normalizeTranscript(transcript.replace(pattern, ""));
      break;
    }
  }

  if (!command) return { accepted: false, command: "" };
  if (command.length < 3) return { accepted: false, command: "" };
  if (!looksLikePrompt(command)) return { accepted: false, command: "" };
  return { accepted: true, command };
}

function looksLikePrompt(command: string): boolean {
  if (/[?]$/.test(command)) return true;
  const words = command.split(/\s+/).filter(Boolean);
  const first = words[0]?.toLowerCase() ?? "";
  if (QUESTION_STARTERS.has(first) || COMMAND_STARTERS.has(first)) return true;
  const firstTwo = `${words[0] ?? ""} ${words[1] ?? ""}`.toLowerCase();
  return (
    firstTwo === "please tell" ||
    firstTwo === "please show" ||
    firstTwo === "please open" ||
    firstTwo === "please search" ||
    firstTwo === "please draft" ||
    firstTwo === "please send"
  );
}

function normalizeTranscript(value: string): string {
  return value
    .replace(/[^\p{L}\p{N}\s?,'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
