const CLAUDE_TOP_LEVEL_BULLET = /^\s*[●•]\s+(.+?)\s*$/;

/**
 * Claude Code transcripts include top-level progress bullets plus
 * tool-result subtext. Labz only needs the user-facing bullet lines.
 */
export function displayClaudeBulletsOnly(content: string): string {
  const bullets = content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.match(CLAUDE_TOP_LEVEL_BULLET)?.[1]?.trim())
    .filter((line): line is string => Boolean(line));

  if (bullets.length === 0) return content;
  return bullets.map((line) => `● ${line}`).join("\n");
}
